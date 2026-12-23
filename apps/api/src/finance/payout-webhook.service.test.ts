import { createHmac } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FieldCrypto } from '@jp2/database';
import type { DatabaseService } from '../database/database.service';
import type { PayoutService } from './payout.service';
import { PayoutWebhookService } from './payout-webhook.service';

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
const event = {
  providerPayoutId: 'payout_sim_8f000000-0000-4000-8000-000000000042',
  providerEventId: 'evt-00000042',
  event: 'paid',
  occurredAt: '2026-12-18T10:00:00.000Z',
};

function authHeaders({ ts = Date.now(), secret = 'webhook-secret-test', hmac = true, custom = null }: { ts?: number; secret?: string; hmac?: boolean; custom?: { providerPayoutId: string; providerEventId: string; event: string; occurredAt: string } | null } = {}): Record<string, string> {
  const tsHeader = String(ts);
  const ev = custom ?? event;
  const manifest = `${ev.providerPayoutId}:${ev.providerEventId}:${ev.event}:${ev.occurredAt}:${tsHeader}`;
  const signature = hmac
    ? createHmac('sha256', secret).update(manifest, 'utf8').digest('hex')
    : 'deadbeef'.repeat(16);
  return { 'x-payout-signature': signature, 'x-payout-timestamp': tsHeader };
}

function buildService({ rows = [{ provider: 'test-simulator', secret: 'webhook-secret-test' }] } = {}) {
  const crypto = new FieldCrypto(KEY);
  const storedRows = rows.map((r) => ({
    id: 'config-1', providerCode: r.provider, environment: 'test', enabled: true,
    webhookSecretEncrypted: crypto.encrypt(r.secret),
  }));
  let existing: unknown[] = [];
  const inserted: Array<Record<string, unknown>> = [];
  const tx = {
    payoutWebhookEvent: {
      findFirst: vi.fn().mockImplementation(async () => existing[0] ?? null),
      create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => { inserted.push(data); return data; }),
    },
    pSPProviderConfig: { findMany: vi.fn().mockResolvedValue(storedRows) },
  };
  const database = {
    withSystem: vi.fn().mockImplementation((callback) => callback(tx)),
  } as unknown as DatabaseService;
  const payouts = { applyTransferEvent: vi.fn().mockResolvedValue({ payoutId: 'payout-1', before: 'PROCESSING', after: 'PAID' }) } as unknown as PayoutService;
  return {
    service: new PayoutWebhookService(database, payouts),
    tx,
    setExisting: (row: unknown) => { existing = row ? [row] : []; },
    getInserted: () => inserted,
  };
}

beforeEach(() => { process.env.AUTH_ENCRYPTION_KEY = KEY; });

describe('PayoutWebhookService', () => {
  it('applies a verified event and records the dedupe row', async () => {
    const { service, getInserted } = buildService();
    const body = Buffer.from(JSON.stringify(event));
    const result = await service.handle(body, authHeaders({}));
    expect(result).toMatchObject({ received: true, duplicate: false, payoutId: 'payout-1' });
    expect(getInserted()).toHaveLength(1);
    expect(getInserted()[0]).toMatchObject({ provider: 'test-simulator', providerEventId: event.providerEventId, status: 'PROCESSED' });
  });

  it('rejects a bad signature', async () => {
    const { service } = buildService();
    const body = Buffer.from(JSON.stringify(event));
    await expect(service.handle(body, authHeaders({ hmac: false })))
      .rejects.toMatchObject({ code: 'WEBHOOK_SIGNATURE_INVALID', status: HttpStatus.UNAUTHORIZED });
  });

  it('rejects a timestamp outside the replay window', async () => {
    const { service } = buildService();
    const body = Buffer.from(JSON.stringify(event));
    await expect(service.handle(body, authHeaders({ ts: Date.now() - 10 * 60_000 })))
      .rejects.toMatchObject({ code: 'WEBHOOK_REPLAY_WINDOW' });
  });

  it('is idempotent — a duplicate event does not apply again', async () => {
    const { service, setExisting, getInserted } = buildService();
    const body = Buffer.from(JSON.stringify(event));
    setExisting({ id: 'dup-1', provider: 'test-simulator', providerEventId: event.providerEventId, providerPayoutId: event.providerPayoutId, event: event.event, status: 'PROCESSED' });
    const result = await service.handle(body, authHeaders({}));
    expect(result).toMatchObject({ duplicate: true });
    expect(getInserted()).toHaveLength(0);
  });

  it('rejects a same-id event with different content', async () => {
    const { service, setExisting } = buildService();
    const tampered = { ...event, event: 'failed' };
    const body = Buffer.from(JSON.stringify(tampered));
    setExisting({ id: 'dup-1', provider: 'test-simulator', providerEventId: event.providerEventId, providerPayoutId: event.providerPayoutId, event: 'paid', status: 'PROCESSED' });
    await expect(service.handle(body, authHeaders({ custom: tampered })))
      .rejects.toMatchObject({ code: 'WEBHOOK_EVENT_CONFLICT' });
  });

  it('fails closed when no config has a matching secret', async () => {
    const { service } = buildService({ rows: [] });
    const body = Buffer.from(JSON.stringify(event));
    await expect(service.handle(body, authHeaders({})))
      .rejects.toMatchObject({ code: 'WEBHOOK_SIGNATURE_INVALID', status: HttpStatus.UNAUTHORIZED });
  });
});
