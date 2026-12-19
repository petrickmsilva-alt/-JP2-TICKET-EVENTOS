import { Injectable } from '@nestjs/common';
import { mercadoPagoSettings } from './mercado-pago.config';
import {
  centsToDecimal, mercadoPagoOrderSchema, mercadoPagoSearchSchema,
  type MercadoPagoOrder,
} from './mercado-pago.types';

export class MercadoPagoClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly unknownOutcome: boolean,
    public readonly retryAfterSeconds: number | null = null,
  ) {
    super(`Mercado Pago request failed: ${code}`);
    this.name = 'MercadoPagoClientError';
  }
}

interface CreatePixInput {
  externalReference: string;
  idempotencyKey: string;
  amount: bigint;
  expiresAt: Date;
  description: string;
  payer: { email: string; fullName: string };
}

@Injectable()
export class MercadoPagoClient {
  async createPixOrder(input: CreatePixInput): Promise<MercadoPagoOrder> {
    const minutes = Math.max(30, Math.min(43_200, Math.ceil((input.expiresAt.getTime() - Date.now()) / 60_000)));
    const [firstName, ...rest] = input.payer.fullName.trim().split(/\s+/u);
    const body = {
      type: 'online',
      processing_mode: 'automatic',
      capture_mode: 'automatic',
      external_reference: input.externalReference,
      total_amount: centsToDecimal(input.amount),
      description: input.description.slice(0, 150),
      payer: {
        email: input.payer.email,
        first_name: (firstName ?? 'Cliente').slice(0, 100),
        ...(rest.length ? { last_name: rest.join(' ').slice(0, 100) } : {}),
      },
      transactions: { payments: [{
        amount: centsToDecimal(input.amount),
        expiration_time: `PT${minutes}M`,
        payment_method: { id: 'pix', type: 'bank_transfer' },
      }] },
    };
    return this.request('/v1/orders', {
      method: 'POST', body, idempotencyKey: input.idempotencyKey,
    }, mercadoPagoOrderSchema);
  }

  async getOrder(id: string): Promise<MercadoPagoOrder> {
    if (!/^[A-Za-z0-9_-]{1,128}$/u.test(id)) throw new MercadoPagoClientError(400, 'INVALID_PROVIDER_ORDER_ID', false);
    return this.request(`/v1/orders/${encodeURIComponent(id)}`, { method: 'GET' }, mercadoPagoOrderSchema);
  }

  async searchByExternalReference(externalReference: string, createdAt: Date): Promise<MercadoPagoOrder[]> {
    const query = new URLSearchParams({
      begin_date: new Date(createdAt.getTime() - 24 * 60 * 60 * 1000).toISOString(),
      end_date: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      external_reference: externalReference,
      type: 'online',
      page: '1',
      page_size: '100',
    });
    const result = await this.request(`/v1/orders?${query.toString()}`, { method: 'GET' }, mercadoPagoSearchSchema);
    return result.data.filter((order) => order.external_reference === externalReference);
  }

  async cancelOrder(id: string, idempotencyKey: string): Promise<MercadoPagoOrder> {
    return this.request(`/v1/orders/${encodeURIComponent(id)}/cancel`, {
      method: 'POST', body: {}, idempotencyKey,
    }, mercadoPagoOrderSchema);
  }

  private async request<T>(
    path: string,
    options: { method: 'GET' | 'POST'; body?: unknown; idempotencyKey?: string },
    schema: { parse(value: unknown): T },
  ): Promise<T> {
    const settings = mercadoPagoSettings();
    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${settings.accessToken}`,
      'content-type': 'application/json',
    };
    if (options.idempotencyKey) headers['x-idempotency-key'] = options.idempotencyKey;
    let response: Response;
    try {
      response = await fetch(new URL(path, `${settings.apiBaseUrl}/`), {
        method: options.method,
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new MercadoPagoClientError(0, 'PROVIDER_UNAVAILABLE', options.method !== 'GET');
    }
    let text: string;
    try { text = await response.text(); }
    catch {
      throw new MercadoPagoClientError(0, 'PROVIDER_RESPONSE_UNAVAILABLE', options.method !== 'GET');
    }
    if (text.length > 3_000_000) {
      throw new MercadoPagoClientError(response.status, 'PROVIDER_RESPONSE_TOO_LARGE', options.method !== 'GET');
    }
    let payload: unknown = null;
    try { payload = text ? JSON.parse(text) : null; } catch { /* handled below */ }
    if (!response.ok) {
      const body = payload as { message?: unknown; error?: unknown; code?: unknown } | null;
      const code = typeof body?.code === 'string' ? body.code
        : typeof body?.error === 'string' ? body.error
          : typeof body?.message === 'string' ? body.message : `HTTP_${response.status}`;
      const retry = Number(response.headers.get('retry-after'));
      const unknownOutcome = options.method !== 'GET'
        && (response.status === 409 || response.status === 423 || response.status === 429 || response.status >= 500);
      throw new MercadoPagoClientError(
        response.status, code.slice(0, 120), unknownOutcome,
        Number.isFinite(retry) && retry > 0 ? Math.ceil(retry) : null,
      );
    }
    try { return schema.parse(payload); } catch {
      // A successful POST may already have created a charge/order even when its
      // response is malformed. Only a valid definitive HTTP error can release.
      throw new MercadoPagoClientError(response.status, 'PROVIDER_PROTOCOL_INVALID', options.method !== 'GET');
    }
  }
}
