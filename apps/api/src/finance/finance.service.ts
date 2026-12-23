import { HttpStatus, Injectable } from '@nestjs/common';
import type { CreateRefundRequestInput, FinanceLedgerQuery, FinanceRefundQuery, RefundDecisionInput } from '@jp2/contracts';
import { CrmService } from '../crm/crm.service';
import { AuditService } from '../audit/audit.service';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { AuthorizationService } from '../identity/authorization.service';
import type { Principal } from '../identity/principal';
import { IdempotencyService } from '../idempotency/idempotency.service';
import type { RequestContext } from '../common/request-context';
import { recordRefundAdjustment } from './ledger';
import { presentLedgerEntry, presentRefund } from './finance.presenter';

@Injectable()
export class FinanceService {
  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly crm: CrmService,
  ) {}

  /** Aggregated financial summary for internal/master scope. */
  async summary(context: RequestContext): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'finance.read.internal');
    return this.database.withPrincipal(principal, async (tx) => {
      const totals = await tx.$queryRaw<Array<{ kind: string; total: bigint }>>`
        SELECT kind, SUM(amount)::bigint AS total FROM "ledger_entries" GROUP BY kind`;
      const refunds = await tx.$queryRaw<Array<{ status: string; count: bigint }>>`
        SELECT status, COUNT(*) AS count FROM "refunds" GROUP BY status`;
      const byKind = new Map(totals.map((row) => [row.kind, row.total]));
      const byStatus = new Map(refunds.map((row) => [row.status, row.count]));
      const gross = byKind.get('GROSS_SALE') ?? 0n;
      const platformFee = byKind.get('PLATFORM_FEE') ?? 0n;
      const pspFee = byKind.get('PSP_FEE') ?? 0n;
      const net = byKind.get('NET_REVENUE') ?? 0n;
      const refundAdjustments = byKind.get('REFUND_ADJUSTMENT') ?? 0n;
      return {
        grossCents: gross.toString(),
        platformFeeCents: platformFee.toString(),
        pspFeeCents: pspFee.toString(),
        netRevenueCents: net.toString(),
        refundAdjustmentCents: refundAdjustments.toString(),
        entryCount: totals.length,
        refunds: {
          requested: Number(byStatus.get('REQUESTED') ?? 0n),
          completed: Number(byStatus.get('COMPLETED') ?? 0n),
          rejected: Number(byStatus.get('REJECTED') ?? 0n),
        },
      };
    });
  }

  /** A single ledger entry (internal only — finance.ledger.read). */
  async getLedgerEntry(context: RequestContext, id: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'finance.ledger.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const entry = await tx.ledgerEntry.findFirst({ where: { id } });
      if (!entry) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Ledger entry not found or outside the authorized scope');
      return presentLedgerEntry(entry);
    });
  }

  /** Filtered list of ledger entries (internal only — finance.ledger.read). */
  async listLedger(context: RequestContext, query: FinanceLedgerQuery): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'finance.ledger.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const entries = await tx.ledgerEntry.findMany({
        where: {
          ...(query.orderId ? { orderId: query.orderId } : {}),
          ...(query.eventId ? { eventId: query.eventId } : {}),
          ...(query.kind ? { kind: query.kind } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit,
      });
      return { items: entries.map((entry) => presentLedgerEntry(entry)) };
    });
  }

  /** List refunds visible to the principal (buyers see own, organizer their scope, internal all). */
  async listRefunds(context: RequestContext, query: FinanceRefundQuery): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'refunds.request');
    return this.database.withPrincipal(principal, async (tx) => {
      const refunds = await tx.refund.findMany({
        where: query.status ? { status: query.status } : {},
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit,
      });
      return { items: refunds.map((refund) => presentRefund(refund)) };
    });
  }

  /** A single refund visible to the principal. */
  async getRefund(context: RequestContext, id: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'refunds.request');
    return this.database.withPrincipal(principal, async (tx) => {
      const refund = await tx.refund.findFirst({ where: { id } });
      if (!refund) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Refund not found or outside the authorized scope');
      return presentRefund(refund);
    });
  }

  /** Buyer/organizer creates a refund request for a confirmed order. */
  async requestRefund(context: RequestContext, input: CreateRefundRequestInput, key: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    return this.audit.captureDenial(principal, {
      action: 'finance.refund.requested', entityType: 'refund', correlationId: context.correlationId,
    }, async () => {
      this.authorization.assert(principal, 'refunds.request');
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'finance.refunds.create', key, request: input,
          organizerId: null,
          operation: async () => {
            const order = await tx.order.findFirst({
              where: { id: input.orderId }, include: { payment: true },
            });
            if (!order) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Order not found or outside the authorized scope');
            this.assertRefundableOrder(principal, order.buyerUserId, order.organizerId, order.status, order.inventoryStatus);
            const paidAmount = order.payment?.amount ?? order.totalAmount;
            const completed = await tx.refund.aggregate({
              where: { orderId: order.id, status: 'COMPLETED' }, _sum: { amount: true },
            });
            const completedAmount = completed._sum.amount ?? 0n;
            const remaining = paidAmount - completedAmount;
            if (BigInt(input.amountCents) > remaining) {
              throw new ApiException(HttpStatus.CONFLICT, 'REFUND_AMOUNT_EXCEEDS_REMAINING', 'The requested refund exceeds the remaining refundable amount');
            }
            const refund = await tx.refund.create({ data: {
              organizerId: order.organizerId, orderId: order.id, paymentId: order.payment?.id ?? null,
              requestedBy: principal.id, amount: BigInt(input.amountCents), currencyCode: 'BRL',
              reason: input.reason, status: 'REQUESTED', correlationId: context.correlationId,
            } });
            const body = presentRefund(refund);
            await this.audit.record(tx, principal, {
              action: 'finance.refund.requested', entityType: 'refund', entityId: refund.id,
              // Tenant-pinned audit fields require an internal context; buyers audit their
              // own action without a tenant binding (RLS is scope-scoped, not buyer-scoped).
              organizerId: principal.isInternal ? order.organizerId : null, after: body, correlationId: context.correlationId,
            });
            return { status: HttpStatus.CREATED, body };
          },
        });
        return result.body;
      }).then(async (result: Record<string, unknown>) => {
        await this.crm.enqueueTrigger('refund', {
          refundId: result.id as string, orderId: result.orderId as string, organizerId: result.organizerId ?? null,
          status: result.status as string, requestedBy: result.requestedBy as string,
        }, context.correlationId, principal.id);
        return result;
      });
    });
  }

  /** Approve/reject a pending refund request (master/operator only, MFA). */
  async decideRefund(context: RequestContext, refundId: string, input: RefundDecisionInput, key: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    return this.audit.captureDenial(principal, {
      action: 'finance.refund.decided', entityType: 'refund', entityId: refundId, correlationId: context.correlationId,
    }, async () => {
      this.authorization.assert(principal, 'refunds.approve');
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'finance.refunds.decide', key,
          request: { refundId, ...input },
          organizerId: null,
          operation: async () => {
            // Lock the refund so two concurrent decisions cannot both commit.
            await tx.$executeRaw`SELECT id FROM "refunds" WHERE id = ${refundId}::uuid FOR UPDATE`;
            const refund = await tx.refund.findFirst({ where: { id: refundId } });
            if (!refund) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Refund not found or outside the authorized scope');
            if (refund.status !== 'REQUESTED') {
              throw new ApiException(HttpStatus.CONFLICT, 'REFUND_NOT_REQUESTED', 'Only a pending refund request can be decided');
            }
            // Segregation of duties: for non-internal principals the requester cannot
            // approve or reject their own request. Internal principals (master/operator)
            // manage the ledger across orders and are exempt (they act as auditors).
            if (!principal.isInternal && refund.requestedBy === principal.id) {
              throw new ApiException(HttpStatus.FORBIDDEN, 'SELF_ACTION_DENIED', 'The requester cannot approve or reject their own refund');
            }

            if (input.decision === 'REJECT') {
              const rejected = await tx.refund.update({
                where: { id: refund.id },
                data: { status: 'REJECTED', decidedBy: principal.id, decidedAt: new Date(), version: { increment: 1 } },
              });
              const body = presentRefund(rejected);
              await this.audit.record(tx, principal, {
                action: 'finance.refund.rejected', entityType: 'refund', entityId: refund.id,
                organizerId: principal.isInternal ? refund.organizerId : null, after: { ...body, rejectReason: input.reason ?? null },
                correlationId: context.correlationId,
              });
              return { status: HttpStatus.OK, body };
            }

            // APPROVE: complete the refund atomically — ledger entry, tickets, status.
            const order = await tx.order.findUniqueOrThrow({
              where: { id: refund.orderId }, include: { items: true, payment: true },
            });
            const paidAmount = order.payment?.amount ?? order.totalAmount;
            const fullRefund = await this.isFullRefund(tx, refund.orderId, paidAmount, refund.amount);
            await recordRefundAdjustment(tx, {
              orderId: refund.orderId, eventId: order.eventId, organizerId: refund.organizerId,
              amount: refund.amount, currencyCode: refund.currencyCode, correlationId: context.correlationId,
            });
            const completed = await tx.refund.update({
              where: { id: refund.id },
              data: { status: 'COMPLETED', decidedBy: principal.id, decidedAt: new Date(), version: { increment: 1 } },
            });
            if (fullRefund && refund.paymentId) {
              // A full refund invalidates the tickets; partial refunds keep them.
              await tx.ticket.updateMany({
                where: { orderId: refund.orderId, status: 'ISSUED' },
                data: { status: 'CANCELLED', cancelledAt: new Date(), version: { increment: 1 } },
              });
            }
            const body = presentRefund(completed);
            await this.audit.record(tx, principal, {
              action: 'finance.refund.approved', entityType: 'refund', entityId: refund.id,
              organizerId: principal.isInternal ? refund.organizerId : null, after: { ...body, fullRefund },
              correlationId: context.correlationId,
            });
            return { status: HttpStatus.OK, body };
          },
        });
        return result.body;
      }).then(async (result: Record<string, unknown>) => {
        await this.crm.enqueueTrigger('refund', {
          refundId: result.id as string, orderId: result.orderId as string, organizerId: result.organizerId ?? null,
          status: result.status as string, decidedBy: result.decidedBy as string | null,
        }, context.correlationId, principal.id);
        return result;
      });
    });
  }

  private assertRefundableOrder(
    principal: Principal,
    buyerUserId: string,
    organizerId: string,
    orderStatus: string,
    inventoryStatus: string,
  ): void {
    if (orderStatus !== 'PAID' || inventoryStatus !== 'CONFIRMED') {
      throw new ApiException(HttpStatus.CONFLICT, 'REFUND_NOT_ALLOWED', 'Only a fully confirmed order can be refunded');
    }
    if (principal.isInternal) return;
    if (principal.profileTypes.includes('BUYER') && buyerUserId !== principal.id) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'BUYER_OWNERSHIP_REQUIRED', 'Only the buyer can request this refund');
    }
    if (principal.profileTypes.includes('ORGANIZER') && !principal.organizerIds.includes(organizerId)) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this organizer');
    }
  }

  private async isFullRefund(
    tx: import('@jp2/database').Prisma.TransactionClient,
    orderId: string,
    paidAmount: bigint,
    amount: bigint,
  ): Promise<boolean> {
    // Full refund = this request completes the remaining refundable balance.
    const completed = await tx.refund.aggregate({
      where: { orderId, status: 'COMPLETED' }, _sum: { amount: true },
    });
    const alreadyCompleted = completed._sum.amount ?? 0n;
    return alreadyCompleted + amount >= paidAmount;
  }
}
