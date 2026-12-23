import { HttpStatus, Injectable } from '@nestjs/common';
import type { CreateCouponInput, CouponListQuery } from '@jp2/contracts';
import type { Coupon } from '@jp2/database';
import { AuditService } from '../audit/audit.service';
import { conflict, unprocessable } from '../common/domain';
import type { RequestContext } from '../common/request-context';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { AuthorizationService } from '../identity/authorization.service';
import type { Principal } from '../identity/principal';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { presentCoupon } from './coupons.presenter';

@Injectable()
export class CouponsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async list(context: RequestContext, query: CouponListQuery): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'coupons.read.internal');
    return this.database.withPrincipal(principal, async (tx) => {
      const where: Record<string, unknown> = {};
      if (query.active !== undefined) where.active = query.active;
      if (principal.isInternal) {
        if (query.organizerId) where.organizerId = query.organizerId;
      } else {
        const scope = this.authorization.organizerScope(principal, 'coupons.read.internal') ?? [];
        if (scope.length === 0) return { items: [] };
        if (query.organizerId && !scope.includes(query.organizerId)) {
          // Organizer scope cannot see another organizer's coupons.
          throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this organizer');
        }
        where.organizerId = query.organizerId ? query.organizerId : { in: scope };
      }
      const coupons = await tx.coupon.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: query.limit,
      });
      return { items: coupons.map((coupon) => presentCoupon(coupon)) };
    });
  }

  async get(context: RequestContext, id: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'coupons.read.internal');
    return this.database.withPrincipal(principal, async (tx) => {
      const coupon = await tx.coupon.findFirst({ where: { id } });
      if (!coupon) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Coupon not found or outside the authorized scope');
      this.assertReadable(principal, coupon);
      return presentCoupon(coupon);
    });
  }

  async create(context: RequestContext, input: CreateCouponInput, key: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    return this.audit.captureDenial(principal, {
      action: 'coupons.create', entityType: 'coupon', correlationId: context.correlationId,
    }, async () => {
      this.authorization.assertInternal(principal);
      const platformScope = !input.organizerId;
      this.authorization.assert(principal, platformScope ? 'coupons.manage.platform' : 'coupons.manage.organizer');
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'coupons.create', key, request: input,
          organizerId: input.organizerId ?? null,
          operation: async () => {
            if (input.organizerId) {
              const organizer = await tx.organizer.findFirst({ where: {
                id: input.organizerId, status: 'APPROVED',
              }, select: { id: true } });
              if (!organizer) unprocessable('ORGANIZER_NOT_APPROVED', 'The organizer must be APPROVED for coupon creation');
            }
            let coupon: Coupon;
            try {
              coupon = await tx.coupon.create({ data: {
                code: input.code, description: input.description ?? null,
                discountType: input.discountType, discountValue: BigInt(input.discountValue),
                organizerId: input.organizerId ?? null,
                ...(input.startsAt ? { startsAt: new Date(input.startsAt) } : {}),
                endsAt: input.endsAt ? new Date(input.endsAt) : null,
                maxUses: input.maxUses ?? null, currentUses: 0,
                active: true, createdBy: principal.id,
              } });
            } catch (error) {
              if (this.errorCode(error) === 'P2002') conflict('COUPON_ALREADY_EXISTS', 'A coupon with this code already exists');
              throw error;
            }
            const body = presentCoupon(coupon);
            await this.audit.record(tx, principal, {
              action: 'coupons.created', entityType: 'coupon', entityId: coupon.id,
              organizerId: coupon.organizerId, after: body, correlationId: context.correlationId,
            });
            return { status: HttpStatus.CREATED, body };
          },
        });
        return result.body;
      });
    });
  }

  async setActive(context: RequestContext, id: string, active: boolean, version: number, key: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    const action = active ? 'coupons.activate' : 'coupons.deactivate';
    return this.audit.captureDenial(principal, {
      action, entityType: 'coupon', entityId: id, correlationId: context.correlationId,
    }, async () => {
      this.authorization.assertInternal(principal);
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: action, key, request: { id, active, version },
          organizerId: null,
          operation: async () => {
            const coupon = await tx.coupon.findFirst({ where: { id } });
            if (!coupon) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Coupon not found');
            const platformScope = !coupon.organizerId;
            this.authorization.assert(principal, platformScope ? 'coupons.manage.platform' : 'coupons.manage.organizer');
            if (coupon.version !== version) conflict('COUPON_VERSION_CONFLICT', 'The coupon changed concurrently');
            if (coupon.active === active) throw new ApiException(HttpStatus.CONFLICT, 'COUPON_STATE_INVALID', 'The coupon is already in that state');
            const previousActive = coupon.active;
            const updated = await tx.coupon.updateMany({ where: { id, version }, data: {
              active, version: { increment: 1 }, updatedAt: new Date(),
            } });
            if (updated.count !== 1) conflict('COUPON_VERSION_CONFLICT', 'The coupon changed concurrently');
            const current = await tx.coupon.findUniqueOrThrow({ where: { id } });
            const body = presentCoupon(current);
            await this.audit.record(tx, principal, {
              action: active ? 'coupons.activated' : 'coupons.deactivated', entityType: 'coupon', entityId: id,
              organizerId: current.organizerId, before: { active: previousActive }, after: body,
              correlationId: context.correlationId,
            });
            return { status: HttpStatus.OK, body };
          },
        });
        return result.body;
      });
    });
  }

  /** Internal: any organizer within scope; organizers: coupons readable by them. */
  private assertReadable(principal: Principal, coupon: Coupon): void {
    if (principal.isInternal) return;
    const scope = this.authorization.organizerScope(principal, 'coupons.read.internal') ?? [];
    if (!coupon.organizerId || !scope.includes(coupon.organizerId)) {
      throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Coupon not found or outside the authorized scope');
    }
  }

  private errorCode(error: unknown): string | null {
    return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : null;
  }
}
