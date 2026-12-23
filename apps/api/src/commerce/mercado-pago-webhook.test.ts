import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { MercadoPagoSettings } from './mercado-pago.config';
import { verifyMercadoPagoWebhook } from './mercado-pago-webhook';

const now = 1_800_000_000_000;
const settings: MercadoPagoSettings = {
  accessToken: 'test-access-token', webhookSecret: 'a-test-webhook-secret-with-entropy',
  liveMode: false, sellerId: 'seller-1', platformOrganizerId: null,
  apiBaseUrl: 'https://api.mercadopago.com',
};

function fixture(resourceId = 'order_123') {
  const rawBody = Buffer.from(JSON.stringify({
    id: 'notification-1', type: 'order', action: 'order.updated', api_version: 'v1',
    live_mode: false, user_id: 'seller-1', data: { id: resourceId },
  }));
  const requestId = 'request-12345';
  const url = `/api/v1/webhooks/mercado-pago?data.id=${encodeURIComponent(resourceId)}&type=order`;
  const sign = (ts: string, id = resourceId.toLowerCase()) => createHmac('sha256', settings.webhookSecret!)
    .update(`id:${id};request-id:${requestId};ts:${ts};`).digest('hex');
  const headers = (ts: string, id?: string) => ({
    'x-request-id': requestId,
    'x-signature': `ts=${ts},v1=${sign(ts, id)}`,
  });
  return { rawBody, requestId, url, sign, headers };
}

function verify(rawBody: Buffer, headers: Record<string, string>, url: string) {
  return verifyMercadoPagoWebhook(rawBody, headers, url, settings, now);
}

describe('Mercado Pago webhook authentication', () => {
  it('accepts a signed current order notification and hashes the raw body', () => {
    const { rawBody, headers, requestId, url } = fixture();
    const ts = String(Math.floor(now / 1000));
    const result = verify(rawBody, headers(ts), url);
    expect(result).toMatchObject({ notificationId: 'notification-1', requestId });
    expect(result.notification.data.id).toBe('order_123');
    expect(result.payloadHash).toMatch(/^[a-f0-9]{64}$/u);
  });

  it('uses the lowercase query ID required by the Orders documentation', () => {
    const { rawBody, headers, url } = fixture('ORD01M28P44G5FG8RJPM579EH56FV');
    const ts = String(now);
    expect(verify(rawBody, headers(ts), url).notification.data.id).toBe('ORD01M28P44G5FG8RJPM579EH56FV');
    expect(() => verify(rawBody, headers(ts, 'ORD01M28P44G5FG8RJPM579EH56FV'), url)).toThrowError(/signature/i);
  });

  it('accepts deterministic second/millisecond timestamps and rejects ambiguous precision', () => {
    const { rawBody, headers, url } = fixture();
    const milliseconds = String(now);
    expect(verify(rawBody, headers(milliseconds), url).notification.data.id).toBe('order_123');
    expect(() => verify(rawBody, headers('123456789012'), url)).toThrowError(/signature/i);
  });

  it('rejects an invalid signature, old replay and excessive future skew', () => {
    const { rawBody, headers, url } = fixture();
    const current = String(Math.floor(now / 1000));
    const invalid = headers(current);
    invalid['x-signature'] = invalid['x-signature']!.replace(/v1=[a-f0-9]{64}/u, `v1=${'0'.repeat(64)}`);
    expect(() => verify(rawBody, invalid, url)).toThrowError(/signature/i);
    expect(() => verify(rawBody, headers(String(Math.floor((now - 301_000) / 1000))), url)).toThrowError(/replay/i);
    expect(() => verify(rawBody, headers(String(Math.floor((now + 31_000) / 1000))), url)).toThrowError(/replay/i);
  });

  it('rejects missing, duplicate, unknown and mismatched query parameters', () => {
    const { rawBody, headers, url } = fixture('ORDER_ABC');
    const ts = String(now);
    const signed = headers(ts);
    expect(() => verify(rawBody, signed, '/api/v1/webhooks/mercado-pago?type=order')).toThrowError(/query/i);
    expect(() => verify(rawBody, signed, `${url}&data.id=ORDER_ABC`)).toThrowError(/query/i);
    expect(() => verify(rawBody, signed, `${url}&client=other-seller`)).toThrowError(/query/i);
    const otherBody = Buffer.from(JSON.stringify({
      id: 'notification-1', type: 'order', action: 'order.updated', live_mode: false,
      user_id: 'seller-1', data: { id: 'ORDER_DIFFERENT' },
    }));
    expect(() => verify(otherBody, signed, url)).toThrowError(/do not match/i);
  });

  it('rejects a different seller or live mode even with a valid HMAC', () => {
    const { rawBody, headers, url } = fixture();
    const ts = String(Math.floor(now / 1000));
    const wrongMode = JSON.parse(rawBody.toString()) as { live_mode: boolean };
    wrongMode.live_mode = true;
    expect(() => verify(Buffer.from(JSON.stringify(wrongMode)), headers(ts), url)).toThrowError(/seller or mode/i);
  });
});
