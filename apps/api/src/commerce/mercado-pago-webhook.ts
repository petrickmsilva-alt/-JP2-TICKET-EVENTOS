import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { ApiException } from '../common/api-exception';
import type { MercadoPagoSettings } from './mercado-pago.config';
import { mercadoPagoNotificationSchema, type MercadoPagoNotification } from './mercado-pago.types';

export interface VerifiedWebhook {
  notification: MercadoPagoNotification;
  notificationId: string;
  requestId: string;
  payloadHash: string;
}

function header(headers: Record<string, string | string[] | undefined>, name: string): string {
  const value = headers[name.toLowerCase()];
  if (typeof value !== 'string' || !value) {
    throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'Webhook headers are missing or ambiguous');
  }
  return value;
}

export function verifyMercadoPagoWebhook(
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
  originalUrl: string,
  settings: MercadoPagoSettings,
  now = Date.now(),
): VerifiedWebhook {
  if (!settings.webhookSecret) {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_NOT_CONFIGURED', 'Webhook secret is not configured');
  }
  if (rawBody.length === 0 || rawBody.length > 32_768) {
    throw new ApiException(HttpStatus.BAD_REQUEST, 'WEBHOOK_BODY_INVALID', 'Webhook body must be non-empty JSON up to 32 KiB');
  }
  let queryId: string;
  try {
    const url = new URL(originalUrl, 'http://webhook.invalid');
    const keys = [...url.searchParams.keys()].sort();
    const ids = url.searchParams.getAll('data.id');
    const types = url.searchParams.getAll('type');
    if (keys.length !== 2 || keys[0] !== 'data.id' || keys[1] !== 'type'
      || ids.length !== 1 || types.length !== 1 || types[0] !== 'order'
      || !/^[A-Za-z0-9_-]{1,128}$/u.test(ids[0] ?? '')) {
      throw new Error('Invalid webhook query');
    }
    queryId = ids[0]!;
  } catch {
    throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'Webhook query must contain one data.id and type=order');
  }
  const requestId = header(headers, 'x-request-id');
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/u.test(requestId)) {
    throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'Invalid webhook request ID');
  }
  const signature = header(headers, 'x-signature');
  const parts = new Map<string, string>();
  for (const part of signature.split(',')) {
    const match = /^(ts|v1)=([^=,]+)$/u.exec(part.trim());
    if (!match || parts.has(match[1]!)) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'Invalid webhook signature format');
    }
    parts.set(match[1]!, match[2]!);
  }
  const ts = parts.get('ts');
  const v1 = parts.get('v1');
  if (parts.size !== 2 || !ts || !v1 || !/^(?:\d{10}|\d{13})$/u.test(ts) || !/^[a-f0-9]{64}$/u.test(v1)) {
    throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'Invalid webhook signature parameters');
  }
  // Ten digits are epoch seconds; thirteen are epoch milliseconds. Other
  // precisions are rejected rather than guessed by retrying signatures.
  const timestamp = ts.length === 13 ? Number(ts) : Number(ts) * 1000;
  if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > 300_000 || timestamp > now + 30_000) {
    throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_REPLAY_WINDOW', 'Webhook timestamp is outside the accepted replay window');
  }

  let payload: unknown;
  try { payload = JSON.parse(rawBody.toString('utf8')); } catch {
    throw new ApiException(HttpStatus.BAD_REQUEST, 'WEBHOOK_BODY_INVALID', 'Webhook body is not valid JSON');
  }
  const parsed = mercadoPagoNotificationSchema.safeParse(payload);
  if (!parsed.success || !/^order\.[a-z_]+$/u.test(parsed.data?.action ?? '')) {
    throw new ApiException(HttpStatus.BAD_REQUEST, 'WEBHOOK_BODY_INVALID', 'Unsupported Mercado Pago order notification');
  }
  const notification = parsed.data;
  if (notification.data.id !== queryId) {
    throw new ApiException(HttpStatus.BAD_REQUEST, 'WEBHOOK_BODY_INVALID', 'Webhook body and query resource IDs do not match');
  }
  // Orders signs the query resource ID, not the JSON body. The official Orders
  // guide requires alphanumeric IDs to be lowercased in this manifest.
  const manifest = `id:${queryId.toLowerCase()};request-id:${requestId};ts:${ts};`;
  const expected = createHmac('sha256', settings.webhookSecret).update(manifest, 'utf8').digest();
  const received = Buffer.from(v1, 'hex');
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'Webhook signature verification failed');
  }
  // These body fields are consistency checks only. Authority for seller, mode,
  // amount and status comes from the authenticated server-to-server GET.
  if (notification.live_mode !== settings.liveMode || String(notification.user_id ?? '') !== settings.sellerId) {
    throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SELLER_OR_MODE_MISMATCH', 'Webhook seller or mode does not match');
  }
  const notificationId = String(notification.id);
  if (!/^[A-Za-z0-9_-]{1,128}$/u.test(notificationId)) {
    throw new ApiException(HttpStatus.BAD_REQUEST, 'WEBHOOK_BODY_INVALID', 'Invalid notification ID');
  }
  return {
    notification, notificationId, requestId,
    payloadHash: createHash('sha256').update(rawBody).digest('hex'),
  };
}
