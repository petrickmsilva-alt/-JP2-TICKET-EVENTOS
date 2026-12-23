import { HttpStatus } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from '../identity/principal';
import type { DatabaseService } from '../database/database.service';
import type { AuthorizationService } from '../identity/authorization.service';
import type { AuditService } from '../audit/audit.service';
import type { IdempotencyService } from '../idempotency/idempotency.service';
import type { RequestContext } from '../common/request-context';
import { PayoutAccountService } from './payout-accounts.service';

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    id: 'user-1',
    isInternal: false,
    organizerIds: ['org-1'],
    permissions: new Map(),
    profileTypes: ['ORGANIZER'],
    roles: [],
    ...overrides,
  } as unknown as Principal;
}

function context(p: Principal): RequestContext {
  return { principal: p, correlationId: 'corr-1', requestId: 'request-1', ip: '127.0.0.1' } as unknown as RequestContext;
}

function accountRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'account-1',
    organizerId: 'org-1',
    beneficiaryName: 'João Example',
    documentType: 'CPF',
    documentEncrypted: '@jp2/database-test-encrypted', // never decrypted in the test path (present uses it)
    documentHash: 'hash-1',
    bankType: 'pix',
    pixKeyEncrypted: '@jp2/database-test-encrypted-pix',
    bankCode: null,
    bankBranch: null,
    bankAccountEncrypted: null,
    bankAccountType: null,
    pspAccountId: null,
    validationStatus: 'VALIDATED',
    payoutEnabled: true,
    version: 1,
    createdBy: 'user-1',
    updatedBy: 'user-1',
    createdAt: new Date('2026-12-25T00:00:00Z'),
    updatedAt: new Date('2026-12-25T00:00:00Z'),
    ...overrides,
  };
}

function buildService({ id = 'account-1', status = 'VALIDATED', enabled = true } = {}) {
  const rows: Record<string, unknown>[] = [];
  const history: Array<{ accountId: string; action: string }> = [];
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    payoutAccount: {
      findFirst: vi.fn().mockImplementation(async ({ where }: { where?: { id?: string } } = {}) => rows.find((r) => r.id === where?.id) ?? null),
      findUnique: vi.fn().mockImplementation(async () => null),
      findMany: vi.fn().mockImplementation(async () => rows),
      create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { ...accountRow(), ...data, id: 'account-1', version: 1, createdAt: new Date(), updatedAt: new Date() };
        rows.push(row);
        return row;
      }),
      update: vi.fn().mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const idx = rows.findIndex((r) => r.id === where.id);
        const base = idx >= 0 ? rows[idx]! : accountRow();
        const updated = { ...base, ...data, updatedAt: new Date() };
        if (idx >= 0) rows[idx] = updated; else rows.push(updated);
        return updated;
      }),
    },
    payoutAccountHistory: {
      create: vi.fn().mockImplementation(async ({ data }: { data: { accountId: string; action: string } }) => { history.push(data); return data; }),
      findMany: vi.fn().mockImplementation(async () => []),
    },
    organizer: { findFirst: vi.fn().mockResolvedValue({ id: 'org-1' }) },
  };
  // patch: history rows are stored, presentation is implicit
  rows.push(accountRow({ id, validationStatus: status, payoutEnabled: enabled }));
  const database = { withPrincipal: vi.fn().mockImplementation((_p, callback) => callback(tx)) } as unknown as DatabaseService;
  const authorization = {
    assert: vi.fn(),
    organizerScope: vi.fn().mockImplementation(() => ['org-1', '11111111-1111-4111-8111-111111111111']),
  } as unknown as AuthorizationService;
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
  return { service: new PayoutAccountService(database, authorization, audit, idempotency), tx, rows, history };
}

beforeEach(() => {
  process.env.AUTH_ENCRYPTION_KEY = KEY;
});

describe('PayoutAccountService', () => {
  it('creates a pix account with encrypted data (never plaintext)', async () => {
    const { service, rows } = buildService();
    const created = await service.create(context(principal()), {
      organizerId: '11111111-1111-4111-8111-111111111111', beneficiaryName: 'João Example', documentType: 'CPF', document: '52998224725',
      bankType: 'pix', pixKey: 'user@example.com', validationStatus: 'PENDING_VALIDATION',
    }, 'key-1');
    expect(created.bankType).toBe('pix');
    expect(created.beneficiaryName).toBe('João Example');
    expect(created.documentLast4).not.toContain('***');
    expect(JSON.stringify(created)).not.toContain('52998224725');
    expect(JSON.stringify(created)).not.toContain('user@example.com');
    // The stored row must carry only encrypted values, never plaintext.
    const stored = rows.find((r) => r.id === created.id);
    expect(String(stored?.documentEncrypted)).not.toContain('52998224725');
    expect(String(stored?.pixKeyEncrypted)).not.toContain('user@example.com');
  });

  it('masks documents/keys in presentation (last4 only, never full)', async () => {
    process.env.AUTH_ENCRYPTION_KEY = KEY;
    const { service, rows } = buildService({ id: 'account-1' });
    // Use the service's mocked primitives to force encrypt/decrypt paths:
    // row comes from seed with encrypt-less placeholders; simulate a real row:
    const row = rows[0]!;
    // The mocked row carries a placeholder encrypted value, so presentation
    // would throw in the REAL decrypt path — swap the row for a wire-real one:
    const { FieldCrypto } = await import('@jp2/database');
    const crypto = new FieldCrypto(KEY);
    row.documentEncrypted = crypto.encrypt('52998224725');
    row.pixKeyEncrypted = crypto.encrypt('user@example.com');
    row.bankAccountEncrypted = null;
    const presentation = await service.get(context(principal()), 'account-1');
    expect((presentation as { id: string }).id).toBe('account-1');
    expect(presentation.documentType).toBe('CPF');
    expect(presentation.documentLast4).toBe('4725');
    expect(presentation.pixKeyLast4).toBe('.com');
    expect(JSON.stringify(presentation)).not.toContain('52998224725');
  });

  it('rejects an organizer updating validation status (internal-only)', async () => {
    const { service } = buildService();
    await expect(service.update(context(principal()), 'account-1', { validationStatus: 'VALIDATED', version: 1 }, 'key-1'))
      .rejects.toMatchObject({ code: 'ACCOUNT_STATUS_INTERNAL_ONLY', status: HttpStatus.FORBIDDEN });
  });

  it('forbids self-service accounts from carrying internal status on create', async () => {
    const { service } = buildService();
    await expect(service.create(context(principal()), {
      organizerId: '11111111-1111-4111-8111-111111111111', beneficiaryName: 'João Example', documentType: 'CPF', document: '52998224725',
      bankType: 'pix', pixKey: 'user@example.com', validationStatus: 'VALIDATED', payoutEnabled: true,
    }, 'key-1')).rejects.toMatchObject({ code: 'ACCOUNT_STATUS_INTERNAL_ONLY', status: HttpStatus.FORBIDDEN });

    // Same self-service create with only defaults is allowed, but must stay unvalidated.
    const created = await service.create(context(principal()), {
      organizerId: '11111111-1111-4111-8111-111111111111', beneficiaryName: 'João Example', documentType: 'CPF', document: '52998224725',
      bankType: 'pix', pixKey: 'user@example.com',
    }, 'key-2');
    expect(created.validationStatus).toBe('PENDING_VALIDATION');
    expect(created.payoutEnabled).toBe(false);
  });

  it('rejects version mismatch (optimistic lock)', async () => {
    const { service } = buildService();
    await expect(service.update(context(principal()), 'account-1', { beneficiaryName: 'Novo Nome', version: 99 }, 'key-1'))
      .rejects.toMatchObject({ code: 'PAYOUT_ACCOUNT_VERSION_MISMATCH', status: HttpStatus.CONFLICT });
  });
});
