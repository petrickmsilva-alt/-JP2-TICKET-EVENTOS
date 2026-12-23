import { HttpStatus } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from '../identity/principal';
import type { DatabaseService } from '../database/database.service';
import type { AuthorizationService } from '../identity/authorization.service';
import type { AuditService } from '../audit/audit.service';
import type { IdempotencyService } from '../idempotency/idempotency.service';
import type { RequestContext } from '../common/request-context';
import { ProviderConfigService } from './provider-config.service';

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    id: 'user-master',
    isInternal: true,
    organizerIds: [],
    permissions: new Map(),
    profileTypes: ['MASTER_ADMIN'],
    roles: [],
    ...overrides,
  } as unknown as Principal;
}

function context(p: Principal): RequestContext {
  return { principal: p, correlationId: 'corr-1', requestId: 'request-1', ip: '127.0.0.1' } as unknown as RequestContext;
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'config-1',
    providerCode: 'test-simulator',
    environment: 'test',
    enabled: true,
    apiKeyEncrypted: null,
    apiSecretEncrypted: null,
    webhookSecretEncrypted: null,
    externalAccountId: null,
    transferParams: null,
    lastVerifiedAt: null,
    version: 1,
    createdBy: 'user-master',
    updatedBy: 'user-master',
    createdAt: new Date('2026-12-25T00:00:00Z'),
    updatedAt: new Date('2026-12-25T00:00:00Z'),
    ...overrides,
  };
}

function buildService() {
  const rows: Array<Record<string, unknown>> = [];
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    pSPProviderConfig: {
      findFirst: vi.fn().mockImplementation(async ({ where }: { where?: Record<string, unknown> } = {}) => rows.find((r) => Object.entries(where ?? {}).every(([key, value]) => r[key] === value)) ?? null),
      findMany: vi.fn().mockImplementation(async () => rows),
      create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => { const r = { ...row(), ...data }; rows.push(r); return r; }),
      update: vi.fn().mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const idx = rows.findIndex((r) => r.id === where.id);
        const updated = idx >= 0 ? { ...rows[idx]!, ...data, updatedAt: new Date() } : { ...row(), ...data, id: where.id };
        if (idx >= 0) rows[idx] = updated; else rows.push(updated);
        return updated;
      }),
    },
  };
  const database = {
    withPrincipal: vi.fn().mockImplementation((_p, callback) => callback(tx)),
    withSystem: vi.fn().mockImplementation((callback) => callback(tx)),
  } as unknown as DatabaseService;
  const authorization = { assert: vi.fn() } as unknown as AuthorizationService;
  const audit = {
    captureDenial: vi.fn().mockImplementation(async (_p, _i, callback) => callback()),
    record: vi.fn().mockResolvedValue(undefined),
  } as unknown as AuditService;
  const idempotency = {
    run: vi.fn().mockImplementation(async ({ operation }) => {
      const result = await operation();
      return { status: result.status, body: result.body, replayed: false };
    }),
  } as unknown as IdempotencyService;
  return { service: new ProviderConfigService(database, authorization, audit, idempotency), tx, rows };
}

beforeEach(() => { process.env.AUTH_ENCRYPTION_KEY = KEY; });

describe('ProviderConfigService', () => {
  it('creates an encrypted config — secrets are never echoed back', async () => {
    const { service, rows } = buildService();
    const created = await service.create(context(principal()), {
      providerCode: 'test-simulator', environment: 'test', apiKey: 'sk-test-1234567890', apiSecret: 'secret-with-entropy',
      webhookSecret: 'wh-test-secret', enabled: true,
    }, 'key-1');
    expect(created.providerCode).toBe('test-simulator');
    expect(created.environment).toBe('test');
    expect(created.apiKeyLast4).toBeDefined();
    expect(created.apiSecretConfigured).toBe(true);
    expect(created.webhookSecretConfigured).toBe(true);
    const stored = rows.find((r) => r.id === created.id);
    expect(String(stored?.apiKeyEncrypted)).not.toContain('sk-test-1234567890');
    expect(JSON.stringify(created)).not.toContain('sk-test-1234567890');
    expect(JSON.stringify(created)).not.toContain('secret-with-entropy');
    expect(JSON.stringify(created)).not.toContain('wh-test-secret');
  });

  it('refuses to enable LIVE without prior verification', async () => {
    const { service } = buildService();
    const created = await service.create(context(principal()), {
      providerCode: 'test-live', environment: 'live', enabled: false,
    }, 'key-1');
    await expect(
      service.update(context(principal()), created.id, { enabled: true, version: 1 }, 'key-2'),
    ).rejects.toMatchObject({ code: 'PROVIDER_LIVE_REQUIRES_VERIFICATION' });
  });

  it('rejects a duplicate provider config for an environment', async () => {
    const { service, rows } = buildService();
    await service.create(context(principal()), { providerCode: 'test-simulator', environment: 'test', enabled: false }, 'key-1');
    expect(rows).toHaveLength(1);
    await expect(
      service.create(context(principal()), { providerCode: 'test-simulator', environment: 'test', enabled: true }, 'key-2'),
    ).rejects.toMatchObject({ code: 'PROVIDER_CONFIG_EXISTS' });
  });

  it('verifies TEST config and stores lastVerifiedAt', async () => {
    const { service } = buildService();
    const created = await service.create(context(principal()), { providerCode: 'test-simulator', environment: 'test', enabled: false }, 'key-1');
    const verified = await service.verify(context(principal()), created.id);
    expect(verified.lastVerifiedAt).toBeTruthy();
  });

  it('LIVE verification fails fast (not implemented in this contour)', async () => {
    const { service } = buildService();
    const created = await service.create(context(principal()), { providerCode: 'live-provider', environment: 'live', enabled: false }, 'key-1');
    await expect(service.verify(context(principal()), created.id))
      .rejects.toMatchObject({ code: 'PAYOUT_PROVIDER_UNVERIFIED', status: HttpStatus.SERVICE_UNAVAILABLE });
  });
});
