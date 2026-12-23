import { HttpStatus } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { Principal } from '../identity/principal';
import type { DatabaseService } from '../database/database.service';
import type { AuthorizationService } from '../identity/authorization.service';
import type { AuditService } from '../audit/audit.service';
import type { IdempotencyService } from '../idempotency/idempotency.service';
import type { RequestContext } from '../common/request-context';
import { PayoutService } from './payout.service';
import { resetTransferProviderInstances } from './transfer/registry';
import { beforeEach } from 'vitest';

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    id: '4f7c4d0a-0000-4000-8000-000000000001',
    isInternal: false,
    organizerIds: ['org-1'],
    permissions: new Map([
      ['finance.settlements.read', [{ roleCode: 'organizer', profileType: 'ORGANIZER', organizerId: 'org-1' }]],
      ['finance.payouts.create', [{ roleCode: 'organizer', profileType: 'ORGANIZER', organizerId: 'org-1' }]],
    ]),
    profileTypes: ['ORGANIZER'],
    roles: [],
    ...overrides,
  } as unknown as Principal;
}

function context(p: Principal): RequestContext {
  return { principal: p, correlationId: 'corr-1', requestId: 'request-1', ip: '127.0.0.1' } as unknown as RequestContext;
}

interface Seed {
  ledger?: Array<{ kind: string; amount: bigint }>;
  orders?: Array<{ status: string; totalAmount: bigint }>;
  payouts?: Array<{ id: string; organizerId: string; requestedBy: string; status: string; amount: bigint; version: number; createdAt?: Date; updatedAt?: Date; providerPayoutId?: string | null }>;
  refundCount?: number;
  event?: Record<string, unknown> | null;
}

function buildService({
  ledger = [], orders = [], payouts = [], refundCount = 0, event = { id: 'event-1', title: 'Festival', organizerId: 'org-1' },
  scope = ['org-1'],
  scopeCreate = ['org-1'],
  assert = vi.fn(),
  adapter: _adapter = null,
}: {
  ledger?: Array<{ kind: string; amount: bigint }>;
  orders?: Array<{ status: string; totalAmount: bigint }>;
  payouts?: Seed['payouts'];
  refundCount?: number;
  event?: Record<string, unknown> | null;
  scope?: string[] | null;
  scopeCreate?: string[] | null;
  assert?: (p: Principal, permissionCode: string) => void;
  adapter?: unknown;
} = {}) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    ledgerEntry: {
      findMany: vi.fn().mockImplementation(async ({ where }: { where?: { organizerId?: string; eventId?: string } } = {}) => {
        if (where?.eventId) return ledger.filter(() => true);
        return ledger;
      }),
    },
    order: {
      findMany: vi.fn().mockImplementation(async () => orders),
    },
    payout: {
      findMany: vi.fn().mockImplementation(async ({ where }: { where?: { status?: { in: string[] } } } = {}) => {
        const rows = payouts.map((p) => ({ createdAt: new Date('2026-12-25T00:00:00Z'), updatedAt: new Date('2026-12-25T00:00:00Z'), currencyCode: 'BRL', reason: '', providerPayoutId: null, correlationId: 'corr-1', decidedBy: null, ...p }));
        if (where?.status?.in) return rows.filter((p) => where.status!.in!.includes(p.status));
        return rows;
      }),
      findFirst: vi.fn().mockImplementation(async ({ where }: { where?: { id?: string } } = {}) => {
        const row = payouts.find((p) => p.id === where?.id) ?? null;
        return row ? { createdAt: new Date('2026-12-25T00:00:00Z'), updatedAt: new Date('2026-12-25T00:00:00Z'), currencyCode: 'BRL', reason: '', providerPayoutId: null, correlationId: 'corr-1', decidedBy: null, ...row } : null;
      }),
      findUnique: vi.fn().mockImplementation(async ({ where }: { where?: { id?: string } } = {}) => {
        const row = payouts.find((p) => p.id === where?.id) ?? null;
        return row ? { createdAt: new Date('2026-12-25T00:00:00Z'), updatedAt: new Date('2026-12-25T00:00:00Z'), currencyCode: 'BRL', reason: '', providerPayoutId: null, correlationId: 'corr-1', decidedBy: null, ...row } : null;
      }),
      create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'payout-new', organizerId: data.organizerId, requestedBy: data.requestedBy, decidedBy: null,
        amount: data.amount, currencyCode: data.currencyCode, status: data.status, reason: data.reason,
        providerPayoutId: null, correlationId: data.correlationId, version: 1,
        createdAt: new Date('2026-12-25T00:00:00Z'), updatedAt: new Date('2026-12-25T00:00:00Z'),
        ...data,
      })),
      update: vi.fn().mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const existing = payouts.find((p) => p.id === where.id) ?? { id: where.id, organizerId: 'org-1', requestedBy: 'user-1', version: 1, amount: 0n, status: 'REQUESTED' };
        return { createdAt: new Date('2026-12-25T00:00:00Z'), currencyCode: 'BRL', reason: '', providerPayoutId: null, correlationId: 'corr-1', decidedBy: null, ...existing, id: where.id, ...data, version: (data.version && typeof data.version === 'object' ? (existing.version ?? 1) + 1 : data.version !== undefined ? data.version : existing.version), updatedAt: new Date() };
      }),
      count: vi.fn().mockResolvedValue(3),
    },
    refund: {
      count: vi.fn().mockResolvedValue(refundCount),
    },
    pSPProviderConfig: { findFirst: vi.fn().mockResolvedValue(null) },
    payoutAccount: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'account-1', organizerId: 'org-1', documentHash: 'h', version: 1,
        validationStatus: 'VALIDATED', payoutEnabled: true, pspAccountId: 'psp-acct-1',
        createdAt: new Date('2026-12-25T00:00:00Z'), updatedAt: new Date('2026-12-25T00:00:00Z'),
      }),
    },
    organizer: {
      findFirst: vi.fn().mockResolvedValue({ id: 'org-1', status: 'APPROVED' }),
    },
    event: {
      findUnique: vi.fn().mockResolvedValue(event),
    },
  };
  const database = {
    withPrincipal: vi.fn().mockImplementation((_principal, callback) => callback(tx)),
    withSystem: vi.fn().mockImplementation((callback) => callback(tx)),
    withAnonymous: vi.fn().mockImplementation((callback) => callback(tx)),
  } as unknown as DatabaseService;
  const authorization = {
    assert: assert ?? vi.fn(),
    organizerScope: vi.fn().mockImplementation((principalArg: Principal, permissionCode: string) => {
      if (permissionCode === 'finance.payouts.create') return scopeCreate;
      return scope;
    }),
  } as unknown as AuthorizationService;
  const audit = {
    captureDenial: vi.fn().mockImplementation(async (_p, _input, callback) => callback()),
    record: vi.fn().mockResolvedValue(undefined),
  } as unknown as AuditService;
  const idempotency = {
    run: vi.fn().mockImplementation(async ({ operation }) => {
      const result = await operation();
      return { status: result.status, body: result.body, replayed: false };
    }),
  } as unknown as IdempotencyService;
  return {
    service: new PayoutService(database, authorization, audit, idempotency),
    tx, authorization, audit, idempotency, database,
  };
}

beforeEach(() => resetTransferProviderInstances());

describe('PayoutService.balance', () => {
  it('computes gross, net, committed, available and pending/blocked from ledger and orders', async () => {
    const { service } = buildService({
      ledger: [
        { kind: 'GROSS_SALE', amount: 100_000n },
        { kind: 'PLATFORM_FEE', amount: 5_000n },
        { kind: 'PSP_FEE', amount: 3_000n },
        { kind: 'NET_REVENUE', amount: 92_000n },
        { kind: 'REFUND_ADJUSTMENT', amount: 10_000n },
      ],
      orders: [
        { status: 'PENDING_PAYMENT', totalAmount: 5_000n },
        { status: 'PAYMENT_REVIEW', totalAmount: 2_000n },
      ],
      payouts: [
        { id: 'p1', organizerId: 'org-1', requestedBy: 'user-1', status: 'REQUESTED', amount: 30_000n, version: 1 },
        { id: 'p2', organizerId: 'org-1', requestedBy: 'user-1', status: 'PROCESSING', amount: 10_000n, version: 1 },
        { id: 'p3', organizerId: 'org-1', requestedBy: 'user-1', status: 'PAID', amount: 5_000n, version: 1 },
      ],
      refundCount: 2,
    });
    const balance = await service.balance(context(principal()), { organizerId: 'org-1' });
    expect(balance).toMatchObject({
      organizerId: 'org-1',
      grossCents: 100_000,
      platformFeesCents: 5_000,
      pspFeesCents: 3_000,
      netAccruedCents: 82_000,
      requestedOrProcessingCents: 45_000,
      availableCents: 100_000 - 5_000 - 3_000 - 10_000 - 45_000,
      pendingCents: 5_000,
      blockedCents: 2_000,
      refundsCompleted: 2,
      payoutsRequested: 2,
      payoutsPaid: 1,
    });
  });

  it('clamps available at zero when committed exceeds accrued net', async () => {
    const { service } = buildService({
      ledger: [{ kind: 'NET_REVENUE', amount: 10_000n }],
      payouts: [{ id: 'p1', organizerId: 'org-1', requestedBy: 'user-1', status: 'PAID', amount: 50_000n, version: 1 }],
    });
    const balance = await service.balance(context(principal()), { organizerId: 'org-1' });
    expect(balance.availableCents).toBe(0);
  });

  it('requires an organizer id for internal principals', async () => {
    const { service } = buildService();
    const internal = principal({ isInternal: true, organizerIds: [] });
    await expect(service.balance(context(internal), {})).rejects.toMatchObject({ code: 'ORGANIZER_REQUIRED', status: HttpStatus.BAD_REQUEST });
  });
});

describe('PayoutService.request', () => {
  it('rejects a payout larger than available', async () => {
    const { service } = buildService({
      ledger: [{ kind: 'NET_REVENUE', amount: 10_000n }],
    });
    await expect(
      service.request(context(principal()), { amountCents: 50_000, reason: 'Queda justa' }, 'key-1'),
    ).rejects.toMatchObject({ code: 'PAYOUT_EXCEEDS_AVAILABLE', status: HttpStatus.CONFLICT });
  });

  it('creates a REQUESTED payout within available balance', async () => {
    const { service } = buildService({
      ledger: [{ kind: 'NET_REVENUE', amount: 100_000n }],
    });
    const payout = await service.request(
      context(principal()), { amountCents: 50_000, reason: 'Repasse mensal' }, 'key-1',
    );
    expect(payout).toMatchObject({ status: 'REQUESTED', amountCents: 50_000, reason: 'Repasse mensal', organizerId: 'org-1' });
  });

  it('rejects an organizer that is not approved', async () => {
    const { service, tx } = buildService({
      ledger: [{ kind: 'NET_REVENUE', amount: 100_000n }],
    });
    (tx.organizer.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await expect(
      service.request(context(principal()), { amountCents: 1, reason: 'snap' }, 'key-1'),
    ).rejects.toMatchObject({ code: 'ORGANIZER_NOT_APPROVED', status: HttpStatus.UNPROCESSABLE_ENTITY });
  });
});

describe('PayoutService lifecycle', () => {
  const base = {
    id: 'payout-1', organizerId: 'org-1', requestedBy: 'user-1', status: 'REQUESTED', amount: 50_000n, version: 1,
  };

  it('approve moves REQUESTED to APPROVED via the test transfer provider and records the reservation', async () => {
    const { service, tx } = buildService({ ledger: [{ kind: 'NET_REVENUE', amount: 100_000n }], payouts: [base] });
    const updated = await service.approve(context(principal({ isInternal: true })), 'payout-1', 'key-1');
    expect(updated.status).toBe('APPROVED');
    expect(updated.providerPayoutId).toMatch(/^payout_sim_/u);
    expect(updated.providerPayoutId).toBeTruthy();
    const holdInserts = (tx.$executeRaw as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(holdInserts).toBeGreaterThan(0);
  });

  it('approve refuses an unenabled account without touching the provider', async () => {
    const { service, tx } = buildService({ payouts: [base] });
    (tx.payoutAccount.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'account-1', organizerId: 'org-1', documentHash: 'h', version: 1,
      validationStatus: 'PENDING_VALIDATION', payoutEnabled: false,
      createdAt: new Date('2026-12-25T00:00:00Z'), updatedAt: new Date('2026-12-25T00:00:00Z'),
    });
    await expect(service.approve(context(principal({ isInternal: true })), 'payout-1', 'key-1'))
      .rejects.toMatchObject({ code: 'PAYOUT_ACCOUNT_NOT_ENABLED' });
  });

  it('approve releases the reservation when the provider rejects the transfer', async () => {
    const { service } = buildService({ ledger: [{ kind: 'NET_REVENUE', amount: 100_000n }], payouts: [base] });
    process.env.PAYOUT_SIM_CREATE_OUTCOME = 'rejected';
    try {
      const updated = await service.approve(context(principal({ isInternal: true })), 'payout-1', 'key-1');
      expect(updated.status).toBe('FAILED');
    } finally {
      delete process.env.PAYOUT_SIM_CREATE_OUTCOME;
    }
  });

  it('approve rejects when already processed', async () => {
    const { service } = buildService({ payouts: [{ ...base, status: 'PAID' }] });
    await expect(service.approve(context(principal({ isInternal: true })), 'payout-1', 'key-1'))
      .rejects.toMatchObject({ code: 'PAYOUT_NOT_REQUESTED' });
  });

  it('cancel by the requester moves REQUESTED to CANCELLED', async () => {
    const { service } = buildService({ payouts: [base] });
    const updated = await service.cancel(context(principal({ id: 'user-1' })), 'payout-1', 'key-1');
    expect(updated.status).toBe('CANCELLED');
  });

  it('cancel by an out-of-scope organizer fails', async () => {
    const { service } = buildService({ scopeCreate: ['org-2'], payouts: [{ id: 'payout-1', organizerId: 'org-1', requestedBy: 'user-1', status: 'REQUESTED', amount: 50_000n, version: 1 }] });
    await expect(service.cancel(context(principal()), 'payout-1', 'key-1'))
      .rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
  });

  it('reject requires a reason and moves REQUESTED to REJECTED', async () => {
    const { service } = buildService({ payouts: [base] });
    const updated = await service.reject(context(principal({ isInternal: true })), 'payout-1', { reason: 'Não aprovado' }, 'key-1');
    expect(updated.status).toBe('REJECTED');
  });

  it('process moves APPROVED to PROCESSING and markPaid finalizes as PAID only when confirmed', async () => {
    const { service } = buildService({ payouts: [{ ...base, status: 'APPROVED', providerPayoutId: 'payout_sim_test' }] });
    const processed = await service.process(context(principal({ isInternal: true })), 'payout-1', 'key-2');
    expect(processed.status).toBe('PROCESSING');
    const updated = await service.markPaid(context(principal({ isInternal: true })), 'payout-1', 'key-3');
    expect(updated.status).toBe('PAID');
  });

  it('markPaid refuses to confirm an untracked payout', async () => {
    const { service } = buildService({ payouts: [{ ...base, status: 'PROCESSING', providerPayoutId: null }] });
    await expect(service.markPaid(context(principal({ isInternal: true })), 'payout-1', 'key-1'))
      .rejects.toMatchObject({ code: 'PAYOUT_PROVIDER_MISSING' });
  });
});

describe('PayoutService.eventReport', () => {
  it('aggregates ledger entries and orders by event', async () => {
    const { service } = buildService({
      ledger: [
        { kind: 'GROSS_SALE', amount: 10_000n },
        { kind: 'PLATFORM_FEE', amount: 500n },
        { kind: 'PSP_FEE', amount: 300n },
        { kind: 'NET_REVENUE', amount: 9_200n },
        { kind: 'REFUND_ADJUSTMENT', amount: 2_000n },
      ],
      orders: [
        { status: 'PAID', totalAmount: 10_000n },
        { status: 'PENDING_PAYMENT', totalAmount: 4_000n },
      ],
    });
    const report = await service.eventReport(context(principal()), 'event-1');
    expect(report).toMatchObject({
      eventId: 'event-1', eventTitle: 'Festival',
      grossCents: 10_000, platformFeesCents: 500, pspFeesCents: 300,
      netAccruedCents: 7_200, refundedCents: 2_000,
      ordersTotal: 2, ordersPaid: 1, ordersPending: 1,
    });
  });

  it('denies an organizer outside the event scope', async () => {
    const { service } = buildService({ scope: ['org-2'] });
    await expect(service.eventReport(context(principal({ organizerIds: ['org-2'] })), 'event-1'))
      .rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
  });

  it('throws 404 for unknown events', async () => {
    const { service } = buildService({ event: null });
    await expect(service.eventReport(context(principal()), 'event-1'))
      .rejects.toMatchObject({ status: HttpStatus.NOT_FOUND });
  });
});

describe('PayoutService.list', () => {
  it('returns scoped payouts for the organizer', async () => {
    const { service } = buildService({
      payouts: [
        { id: 'p1', organizerId: 'org-1', requestedBy: 'user-1', status: 'REQUESTED', amount: 100n, version: 1 },
      ],
    });
    const response = await service.list(context(principal({ id: 'user-1' })), { limit: 10 });
    expect(response.items).toHaveLength(1);
    expect(response.items[0]!.status).toBe('REQUESTED');
  });
});
