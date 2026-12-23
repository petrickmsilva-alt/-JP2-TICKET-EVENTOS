import { HttpStatus } from '@nestjs/common';
import { ApiException } from '../common/api-exception';

export interface MercadoPagoSettings {
  accessToken: string;
  webhookSecret: string | null;
  liveMode: boolean;
  sellerId: string;
  platformOrganizerId: string | null;
  apiBaseUrl: string;
}

function configured(value: string | undefined, name: string, minimum: number): string {
  const normalized = value?.trim() ?? '';
  if (normalized.length < minimum || normalized.length > 4_096 || /\s/u.test(normalized)) {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_NOT_CONFIGURED', `${name} is not configured correctly`);
  }
  return normalized;
}

export function mercadoPagoSettings(options: { webhook?: boolean } = {}): MercadoPagoSettings {
  const liveMode = process.env.MERCADO_PAGO_LIVE_MODE === 'true';
  if (process.env.MERCADO_PAGO_LIVE_MODE !== undefined && !['true', 'false'].includes(process.env.MERCADO_PAGO_LIVE_MODE)) {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_NOT_CONFIGURED', 'MERCADO_PAGO_LIVE_MODE must be true or false');
  }
  const accessToken = configured(process.env.MERCADO_PAGO_ACCESS_TOKEN, 'MERCADO_PAGO_ACCESS_TOKEN', 10);
  const webhookSecret = process.env.MERCADO_PAGO_WEBHOOK_SECRET
    ? configured(process.env.MERCADO_PAGO_WEBHOOK_SECRET, 'MERCADO_PAGO_WEBHOOK_SECRET', 16)
    : null;
  const sellerId = configured(process.env.MERCADO_PAGO_SELLER_ID, 'MERCADO_PAGO_SELLER_ID', 1);
  const platformOrganizerId = process.env.JP2K_PLATFORM_ORGANIZER_ID?.trim() || null;
  if (platformOrganizerId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(platformOrganizerId)) {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_NOT_CONFIGURED', 'JP2K_PLATFORM_ORGANIZER_ID must be a UUID');
  }
  if (options.webhook && !webhookSecret) {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_NOT_CONFIGURED', 'MERCADO_PAGO_WEBHOOK_SECRET is required');
  }

  if (liveMode) {
    if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_REAL_SALES !== 'true'
      || process.env.REAL_WORKFLOW_APPROVED !== 'true' || !webhookSecret || !platformOrganizerId) {
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'REAL_SALES_LOCKED', 'Real Pix sales require explicit production, seller and workflow approval');
    }
    const origin = publicWebOrigin();
    if (origin.protocol !== 'https:') {
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'REAL_SALES_LOCKED', 'Real Pix sales require an HTTPS public origin');
    }
  } else if (process.env.NODE_ENV === 'production') {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'REAL_SALES_LOCKED', 'Test Mercado Pago credentials cannot be used in production');
  }

  let apiBaseUrl = 'https://api.mercadopago.com';
  if (process.env.MERCADO_PAGO_API_URL) {
    if (process.env.NODE_ENV !== 'test') {
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_NOT_CONFIGURED', 'Mercado Pago API URL override is allowed only in tests');
    }
    const parsed = new URL(process.env.MERCADO_PAGO_API_URL);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password
      || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_NOT_CONFIGURED', 'Invalid Mercado Pago test API URL');
    }
    apiBaseUrl = parsed.origin;
  }
  return { accessToken, webhookSecret, liveMode, sellerId, platformOrganizerId, apiBaseUrl };
}

export function publicWebOrigin(): URL {
  const value = process.env.WEB_ORIGIN ?? (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3000');
  let origin: URL;
  try { origin = new URL(value); } catch {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_NOT_CONFIGURED', 'WEB_ORIGIN is required');
  }
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password
    || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_NOT_CONFIGURED', 'WEB_ORIGIN must be an HTTP(S) origin');
  }
  return origin;
}

export function reservationMinutes(): number {
  const value = Number(process.env.ORDER_RESERVATION_MINUTES ?? 30);
  // Mercado Pago documents a 30-minute minimum for this Pix integration.
  if (!Number.isInteger(value) || value < 30 || value > 43_200) {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_NOT_CONFIGURED', 'ORDER_RESERVATION_MINUTES must be between 30 and 43200');
  }
  return value;
}
