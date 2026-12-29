import { HttpStatus } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { Coupon } from '@jp2/database';
import type { CouponListQuery } from '@jp2/contracts';
import type { RequestContext } from '../common/request-context';
import type { Principal } from '../identity/principal';
import type { DatabaseService } from '../database/database.service';
import type { AuthorizationService } from '../identity/authorization.service';
import type { AuditService } from '../audit/audit.service';
import type { IdempotencyService } from '../idempotency/idempotency.service';
import { presentCoupon } from './coupons.presenter';
import { CouponsService } from './coupons.service';

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    id: '4f7c4d0a-0000-4000-8000-000000000001',
    email: 'operator@example.test',
    fullName: 'Operator',
    status: 'ACTIVE',
    mfaEnabled: true, mustChangePassword: false,
    sessionId: 'session-1',
    sessionExpiresAt: new Date(Date.now() + 3_600_000),
    mfaVerifiedAt: new Date(),
    csrfTokenHash: 'x',
    sessionTokenHash: 'x',
    roles: [{ code: 'internal_operator', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL', organizerId: null }],
    profileTypes: ['INTERNAL_OPERATOR'],
    organizerIds: [],
    isInternal: true,
    permissions: new Map([['coupons.read.internal', [{ roleCode: 'internal_operator', profileType: 'INTERNAL_OPERATOR' as const, organizerId: null }]]]),
    ...overrides,
  } as Principal;
}

function context(p: Principal): RequestContext {
  return { principal: p, correlationId: 'correlation-1', requestId: 'request-1' } as unknown as RequestContext;
}

function couponRow(overrides: Partial<Coupon> = {}): Coupon {
  return {
    id: '9d8e2c3a-0000-4000-8000-000000000001',
    code: 'TEST-10',
    description: 'test coupon',
    discountType: 'PERCENTAGE',
    discountValue: BigInt(10),
    organizerId: null,
    startsAt: new Date('2026-12-01T00:00:00Z'),
    endsAt: null,
    maxUses: null,
    currentUses: 0,
    active: true,
    createdBy: '4f7c4d0a-0000-4000-8000-000000000001',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    version: 1,
    ...overrides,
  } as Coupon;
}

function buildService({
  findMany = [],
  findFirst = null,
  create = null,
  organizerExists = true,
  findUniqueOrThrow = null,
  updateMany = { count: 1 },
}: {
  findMany?: Coupon[];
  findFirst?: Coupon | null;
  create?: Coupon | { error: Error } | null;
  organizerExists?: boolean;
  findUniqueOrThrow?: Coupon | null;
  updateMany?: { count: number };
} = {}) {
  const tx = {
    coupon: {
      findMany: vi.fn().mockResolvedValue(findMany),
      findFirst: vi.fn().mockResolvedValue(findFirst),
      create: vi.fn().mockImplementation(async () => {
        if (create && typeof create === 'object' && 'error' in create) throw (create as { error: Error }).error;
        return create as Coupon;
      }),
      updateMany: vi.fn().mockResolvedValue(updateMany),
      findUniqueOrThrow: vi.fn().mockResolvedValue(findUniqueOrThrow ?? findFirst),
    },
    organizer: {
      findFirst: vi.fn().mockResolvedValue(organizerExists ? { id: 'org-1' } : null),
    },
  };
  const database = {
    withPrincipal: vi.fn().mockImplementation((_principal, callback) => callback(tx)),
  } as unknown as DatabaseService;
  const authorization = {
    assert: vi.fn(),
    assertInternal: vi.fn(),
    organizerScope: vi.fn().mockReturnValue(['org-1']),
  } as unknown as AuthorizationService;
  const audit = {
    captureDenial: vi.fn().mockImplementation(async (_p, _meta, callback) => callback()),
    record: vi.fn(),
  } as unknown as AuditService;
  const idempotency = {
    run: vi.fn().mockImplementation(async ({ operation }) => ({ status: HttpStatus.OK, body: (await operation()).body, replayed: false })),
  } as unknown as IdempotencyService;
  return { service: new CouponsService(database, authorization, audit, idempotency), tx, authorization, audit, idempotency, database };
}

describe('presentCoupon', () => {
  it('converts bigint values and dates to safe API shapes', () => {
    const present = presentCoupon(couponRow());
    expect(present).toMatchObject({
      id: '9d8e2c3a-0000-4000-8000-000000000001',
      code: 'TEST-10',
      discountValue: 10,
      startsAt: '2026-12-01T00:00:00.000Z',
      endsAt: null,
      maxUses: null,
      currentUses: 0,
      active: true,
      version: 1,
    });
    expect(present.id).toEqual(expect.any(String));
  });
});

describe('CouponsService', () => {
  it('list scopes organizers to their own organizers and rejects foreign queries', async () => {
    const p = principal({ isInternal: false, profileTypes: ['ORGANIZER'], roles: [{ code: 'organizer_scope', profileType: 'ORGANIZER', scope: 'ORGANIZER', organizerId: 'org-1' }] });
    const { service } = buildService({ findMany: [couponRow({ organizerId: 'org-1' })] });
    const response = await service.list(context(p), { limit: 10 } as CouponListQuery);
    expect(response.items).toHaveLength(1);

    await expect(service.list(context(p), { limit: 10, organizerId: 'org-2' } as CouponListQuery)).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      code: 'ORGANIZER_SCOPE_DENIED',
    });
  });

  it('list returns an empty item set for an organizer without scope', async () => {
    const p = principal({ isInternal: false, profileTypes: ['ORGANIZER'] });
    const { service, authorization } = buildService({ findMany: [] });
    (authorization as any).organizerScope.mockReturnValue([]);
    expect(await service.list(context(p), { limit: 10 } as CouponListQuery)).toEqual({ items: [] });
  });

  it('get hides out-of-scope coupons from organizers', async () => {
    const p = principal({ isInternal: false, profileTypes: ['ORGANIZER'], roles: [{ code: 'organizer_scope', profileType: 'ORGANIZER', scope: 'ORGANIZER', organizerId: 'org-1' }] });
    const { service } = buildService({ findFirst: couponRow({ organizerId: 'org-2' }) });
    await expect(service.get(context(p), '9d8e2c3a-0000-4000-8000-000000000001')).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      code: 'NOT_FOUND',
    });
  });

  it('create rejects a coupon for an organizer that is not APPROVED with 422', async () => {
    const { service } = buildService({ organizerExists: false, create: couponRow() });
    await expect(service.create(context(principal()), {
      code: 'TEST-10', discountType: 'PERCENTAGE', discountValue: 10, organizerId: 'org-1',
    }, 'key-1')).rejects.toMatchObject({ status: HttpStatus.UNPROCESSABLE_ENTITY, code: 'ORGANIZER_NOT_APPROVED' });
  });

  it('create maps a duplicate code to 409 COUPON_ALREADY_EXISTS', async () => {
    const { service } = buildService({ create: { error: Object.assign(new Error('duplicate'), { code: 'P2002' }) } });
    await expect(service.create(context(principal()), {
      code: 'TEST-10', discountType: 'PERCENTAGE', discountValue: 10,
    }, 'key-1')).rejects.toMatchObject({ status: HttpStatus.CONFLICT, code: 'COUPON_ALREADY_EXISTS' });
  });

  it('create uses manage.platform for an organizer-less coupon and manage.organizer for an organizer-scoped one', async () => {
    const { service, authorization } = buildService({ create: couponRow() });
    await service.create(context(principal()), { code: 'TEST-10', discountType: 'FIXED_AMOUNT', discountValue: 1_000 }, 'key-1');
    expect(authorization.assert).toHaveBeenCalledWith(expect.anything(), 'coupons.manage.platform');

    const { service: scopedService, authorization: scopedAuth } = buildService({ create: couponRow({ organizerId: 'org-1' }) });
    await scopedService.create(context(principal()), {
      code: 'TEST-10', discountType: 'FIXED_AMOUNT', discountValue: 1_000, organizerId: 'org-1',
    }, 'key-1');
    expect(scopedAuth.assert).toHaveBeenCalledWith(expect.anything(), 'coupons.manage.organizer');
  });

  it('setActive rejects a stale version with 409 COUPON_VERSION_CONFLICT', async () => {
    const { service, tx } = buildService({ findFirst: couponRow({ version: 2 }) });
    await expect(service.setActive(context(principal()), '9d8e2c3a-0000-4000-8000-000000000001', false, 1, 'key-1')).rejects.toMatchObject({
      status: HttpStatus.CONFLICT, code: 'COUPON_VERSION_CONFLICT',
    });
    expect(tx.coupon.updateMany).not.toHaveBeenCalled();
  });

  it('setActive rejects a coupon already in the target state with 409 COUPON_STATE_INVALID', async () => {
    const { service } = buildService({ findFirst: couponRow({ active: true, version: 1 }) });
    await expect(service.setActive(context(principal()), '9d8e2c3a-0000-4000-8000-000000000001', true, 1, 'key-1')).rejects.toMatchObject({
      status: HttpStatus.CONFLICT, code: 'COUPON_STATE_INVALID',
    });
  });

  it('setActive flips state optimistically and re-reads the updated coupon', async () => {
    const stale = couponRow({ active: true, version: 1 });
    const fresh = couponRow({ active: false, version: 2 });
    const { service, tx } = buildService({ findFirst: stale, findUniqueOrThrow: fresh, updateMany: { count: 1 } });
    const response = await service.setActive(context(principal()), stale.id, false, stale.version, 'key-1');
    expect(response).toMatchObject({ active: false, version: 2 });
    expect(tx.coupon.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: stale.id, version: 1 }),
      data: expect.objectContaining({ active: false }),
    }));
  });
});
