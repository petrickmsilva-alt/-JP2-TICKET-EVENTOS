import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma } from '@jp2/database';
import type {
  BalanceQuery, CreatePayoutInput, EventFinanceReport, PayoutListQuery, PayoutPresentation, OrganizerBalance,
  PayoutRejectInput,
} from '@jp2/contracts';
import { payoutListQuerySchema, payoutRejectSchema, payoutRequestSchema } from '@jp2/contracts';
import { AuditService } from '../audit/audit.service';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { AuthorizationService } from '../identity/authorization.service';
import type { Principal } from '../identity/principal';
import { IdempotencyService } from '../idempotency/idempotency.service';
import type { RequestContext } from '../common/request-context';
import { payoutPresenter } from './payout-adapter';
import { recordPayoutHold, recordPayoutRelease, recordPayoutPaid, ledgerHasPayoutState } from './ledger';
import { resolveTransferProviderForPayout } from './transfer/resolve';

const PAYOUT_PENDING_STATUSES = ['REQUESTED', 'APPROVED', 'PROCESSING', 'REQUIRES_ACTION'] as const;


const PROVIDER_TO_TARGET: Record<string, 'PROCESSING' | 'PAID' | 'FAILED' | 'REQUIRES_ACTION' | null> = {
  pending: null,
  processing: 'PROCESSING',
  paid: 'PAID',
  requires_action: 'REQUIRES_ACTION',
  failed: 'FAILED',
};


async function recordPayoutPaidOnce(
  tx: Prisma.TransactionClient,
  payout: { id: string; organizerId: string; amount: bigint; correlationId: string },
): Promise<void> {
  if (await ledgerHasPayoutState(tx, { organizerId: payout.organizerId, kind: 'PAYOUT_PAID', correlationId: payout.correlationId })) return;
  await recordPayoutPaid(tx, { organizerId: payout.organizerId, payoutId: payout.id, amount: payout.amount, correlationId: payout.correlationId });
}

function mapProviderStatus(providerStatus: string): 'PROCESSING' | 'PAID' | 'FAILED' | 'REQUIRES_ACTION' {
  const mapped = PROVIDER_TO_TARGET[providerStatus];
  // pending/unknown statuses are treated as processing (not confirmed)
  return mapped ?? 'PROCESSING';
}

@Injectable()
export class PayoutService {
  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  /** Organizer-scoped payout balance. Computed from ledger + orders + payouts. */
  async balance(context: RequestContext, query: BalanceQuery): Promise<OrganizerBalance> {
    const { principal } = context;
    this.authorization.assert(principal, 'finance.settlements.read');
    const organizerId = this.resolveOrganizerId(principal, query.organizerId);
    return this.database.withPrincipal(principal, async (tx) => {
      const ledger = await tx.ledgerEntry.findMany({
        where: { organizerId }, select: { kind: true, amount: true },
      });
      const amount = (kind: string) => ledger.filter((row) => row.kind === kind).reduce((sum, row) => sum + row.amount, 0n);
      const gross = amount('GROSS_SALE');
      const platform = amount('PLATFORM_FEE');
      const psp = amount('PSP_FEE');
      const net = amount('NET_REVENUE');
      const refunds = amount('REFUND_ADJUSTMENT');

      const orders = await tx.order.findMany({
        where: { organizerId, status: { in: ['PENDING_PAYMENT', 'PAYMENT_REVIEW'] } },
        select: { status: true, totalAmount: true },
      });
      const pendingCents = orders.filter((order) => order.status === 'PENDING_PAYMENT').reduce((sum, order) => sum + order.totalAmount, 0n);
      const blockedCents = orders.filter((order) => order.status === 'PAYMENT_REVIEW').reduce((sum, order) => sum + order.totalAmount, 0n);

      const payoutRows = await tx.payout.findMany({
        where: { organizerId }, select: { status: true, amount: true },
      });
      const committed = payoutRows
        .filter((row) => ['REQUESTED', 'APPROVED', 'PROCESSING', 'PAID', 'REQUIRES_ACTION'].includes(row.status))
        .reduce((sum, row) => sum + row.amount, 0n);
      const refundsCount = await tx.refund.count({ where: { organizerId, status: 'COMPLETED' } });
      const payoutsRequested = payoutRows.filter((row) => ['REQUESTED', 'APPROVED', 'PROCESSING', 'REQUIRES_ACTION'].includes(row.status)).length;
      const payoutsPaid = payoutRows.filter((row) => row.status === 'PAID').length;

      const netAccrued = net - refunds;
      const available = netAccrued > committed ? netAccrued - committed : 0n;
      return {
        organizerId,
        grossCents: Number(gross),
        refundedCents: Number(refunds),
        platformFeesCents: Number(platform),
        pspFeesCents: Number(psp),
        netAccruedCents: Number(netAccrued),
        requestedOrProcessingCents: Number(committed),
        availableCents: Number(available),
        pendingCents: Number(pendingCents),
        blockedCents: Number(blockedCents),
        refundsCompleted: refundsCount,
        payoutsRequested,
        payoutsPaid,
      };
    });
  }

  /** Per-event finance report (gross, platform/psp fees, net, refunds, orders). */
  async eventReport(context: RequestContext, eventId: string): Promise<EventFinanceReport> {
    const { principal } = context;
    this.authorization.assert(principal, 'finance.settlements.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const event = await tx.event.findUnique({ where: { id: eventId }, select: { id: true, title: true, organizerId: true } });
      if (!event) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Event not found or outside the authorized scope');
      if (!principal.isInternal
        && !this.authorization.organizerScope(principal, 'finance.settlements.read')?.includes(event.organizerId)) {
        throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this event');
      }

      const ledger = await tx.ledgerEntry.findMany({ where: { eventId }, select: { kind: true, amount: true } });
      const orders = await tx.order.findMany({ where: { eventId }, select: { status: true, totalAmount: true } });

      const amount = (kind: string) => ledger.filter((row) => row.kind === kind).reduce((sum, row) => sum + row.amount, 0n);
      const refunded = amount('REFUND_ADJUSTMENT');
      return {
        eventId: event.id,
        eventTitle: event.title,
        grossCents: Number(amount('GROSS_SALE')),
        platformFeesCents: Number(amount('PLATFORM_FEE')),
        pspFeesCents: Number(amount('PSP_FEE')),
        netAccruedCents: Number(amount('NET_REVENUE') - refunded),
        refundedCents: Number(refunded),
        ordersTotal: orders.length,
        ordersPaid: orders.filter((order) => order.status === 'PAID').length,
        ordersPending: orders.filter((order) => ['PENDING_PAYMENT', 'PAYMENT_REVIEW'].includes(order.status)).length,
      };
    });
  }

  /** List payouts scoped to the principal. */
  async list(context: RequestContext, query: PayoutListQuery): Promise<{ items: PayoutPresentation[] }> {
    const { principal } = context;
    this.authorization.assert(principal, 'finance.settlements.read');
    const parsed = payoutListQuerySchema.parse(query);
    const internal = principal.isInternal;
    let organizerId: string | null = null;
    if (internal) {
      organizerId = parsed.organizerId ?? null;
    } else {
      const allowed = this.authorization.organizerScope(principal, 'finance.settlements.read') ?? [];
      if (parsed.organizerId) {
        if (!allowed.includes(parsed.organizerId)) {
          throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this organizer');
        }
        organizerId = parsed.organizerId;
      } else {
        // No filter requested: scope to rows the principal requested; a
        // multi-organizer principal sees everything they own, not just the first.
        organizerId = null;
      }
    }
    return this.database.withPrincipal(principal, async (tx) => {
      const rows = await tx.payout.findMany({
        where: {
          ...(organizerId ? { organizerId } : {}),
          ...(parsed.status ? { status: parsed.status } : {}),
          ...(internal ? {} : { requestedBy: principal.id }),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: parsed.limit,
      });
      return { items: rows.map((row) => payoutPresenter(row)) };
    });
  }

  async get(context: RequestContext, id: string): Promise<PayoutPresentation> {
    const { principal } = context;
    this.authorization.assert(principal, 'finance.settlements.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const payout = await tx.payout.findFirst({ where: { id } });
      if (!payout) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payout not found or outside the authorized scope');
      return payoutPresenter(payout);
    });
  }

  /** Organizer-scoped payout request (idempotent). */
  async request(context: RequestContext, input: CreatePayoutInput, key: string): Promise<PayoutPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'finance.payout.requested', entityType: 'payout', correlationId,
    }, async () => {
      this.authorization.assert(principal, 'finance.payouts.create');
      const parsed = payoutRequestSchema.parse(input);
      const organizerId = this.resolveOrganizerId(principal, parsed.organizerId);
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'finance.payouts.create', key,
          request: { amountCents: parsed.amountCents, reason: parsed.reason, organizerId },
          organizerId,
          operation: async () => {
            const organizer = await tx.organizer.findFirst({
              where: { id: organizerId, status: 'APPROVED', onboardingStatus: 'APPROVED' },
              select: { id: true },
            });
            if (!organizer) {
              throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, 'ORGANIZER_NOT_APPROVED', 'Payouts are only allowed for approved organizers — finish the habilitação flow first');
            }
            const balance = await this.balanceInside(tx, organizerId);
            if (BigInt(parsed.amountCents) > balance.availableCents) {
              throw new ApiException(HttpStatus.CONFLICT, 'PAYOUT_EXCEEDS_AVAILABLE', 'The requested payout exceeds the available balance');
            }
            const created = await tx.payout.create({
              data: {
                organizerId, requestedBy: principal.id, amount: BigInt(parsed.amountCents), currencyCode: 'BRL',
                status: 'REQUESTED', reason: parsed.reason, correlationId,
              },
            });
            const body = payoutPresenter(created);
            await this.audit.record(tx, principal, {
              action: 'finance.payout.requested', entityType: 'payout', entityId: created.id,
              organizerId: principal.isInternal ? organizerId : null, after: { ...body }, correlationId,
            });
            return { status: HttpStatus.CREATED, body };
          },
        });
        return result.body;
      });
    });
  }

  /**
   * Internal: approve a REQUESTED payout — validates the account, the balance,
   * reserves the funds in the ledger and sends the transfer to the provider.
   */
  async approve(context: RequestContext, payoutId: string, key: string): Promise<PayoutPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'finance.payout.approved', entityType: 'payout', entityId: payoutId, correlationId,
    }, async () => {
      this.authorization.assert(principal, 'finance.payouts.approve');
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'finance.payouts.approve', key,
          request: { payoutId }, organizerId: null,
          operation: async () => {
            await tx.$queryRaw`SELECT id FROM payouts WHERE id = ${payoutId}::uuid FOR UPDATE`;
            const payout = await tx.payout.findUnique({ where: { id: payoutId } });
            if (!payout) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payout not found or outside the authorized scope');
            if (payout.status !== 'REQUESTED') {
              throw new ApiException(HttpStatus.CONFLICT, 'PAYOUT_NOT_REQUESTED', 'Only a pending payout request can be approved');
            }
            const account = await tx.payoutAccount.findUnique({ where: { organizerId: payout.organizerId } });
            if (!account) {
              throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, 'PAYOUT_ACCOUNT_MISSING', 'An approved payout account is required before approval');
            }
            if (!account.payoutEnabled || account.validationStatus !== 'VALIDATED') {
              throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, 'PAYOUT_ACCOUNT_NOT_ENABLED', 'The organizer payout account is pending validation or not enabled');
            }
            // The requested payout is already reserved in the committed set (it
            // was validated at request time). The approve check is against the
            // remaining balance EXCLUDING this payout — it protects against a
            // parallel payout being approved first.
            const committedOther = await this.committedCentsExcluding(tx, payout.organizerId, payout.id);
            const netAccrued = await this.netAccruedCents(tx, payout.organizerId);
            const remainder = netAccrued > committedOther ? netAccrued - committedOther : 0n;
            if (BigInt(payout.amount) > remainder) {
              throw new ApiException(HttpStatus.CONFLICT, 'PAYOUT_EXCEEDS_AVAILABLE', 'The payout exceeds the available balance');
            }
            if (!await ledgerHasPayoutState(tx, { organizerId: payout.organizerId, kind: 'PAYOUT_HOLD', correlationId: payout.correlationId })) {
              await recordPayoutHold(tx, {
                organizerId: payout.organizerId, payoutId: payout.id,
                amount: payout.amount, correlationId: payout.correlationId,
              });
            }
            const { provider } = await resolveTransferProviderForPayout(tx);
            const transfer = await provider.createTransfer({
              payoutId: payout.id,
              organizerId: payout.organizerId,
              amountCents: Number(payout.amount),
              currencyCode: payout.currencyCode,
              providerReference: payout.correlationId,
              destinationRef: account.pspAccountId ?? `account:${account.id}`,
            });
            if (transfer.status === 'rejected') {
              const released = await this.releaseReservationInside(tx, payout, transfer.reason ?? 'Payment provider rejected the transfer');
              const updated = await tx.payout.update({
                where: { id: payout.id },
                data: { status: 'FAILED', decidedBy: principal.id, providerFailureReason: transfer.reason ?? 'Payment provider rejected the transfer', version: { increment: 1 } },
              });
              const body = payoutPresenter(updated);
              await this.audit.record(tx, principal, {
                action: 'finance.payout.failed', entityType: 'payout', entityId: payout.id, organizerId: payout.organizerId,
                after: { ...body, holdReleased: released }, correlationId,
              });
              return { status: HttpStatus.OK, body };
            }
            const updated = await tx.payout.update({
              where: { id: payout.id },
              data: { status: 'APPROVED', providerPayoutId: transfer.providerPayoutId ?? null, decidedBy: principal.id, version: { increment: 1 } },
            });
            const body = payoutPresenter(updated);
            await this.audit.record(tx, principal, {
              action: 'finance.payout.approved', entityType: 'payout', entityId: payout.id, organizerId: payout.organizerId,
              after: { ...body, providerId: transfer.providerPayoutId }, correlationId,
            });
            return { status: HttpStatus.OK, body };
          },
        });
        return result.body;
      });
    });
  }

  /**
   * Internal: query the provider for the transfer status and move the payout
   * to the real state (PROCESSING/PAID/REQUIRES_ACTION/FAILED). Never claims
   * PAID without provider confirmation.
   */
  async process(context: RequestContext, payoutId: string, key: string): Promise<PayoutPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'finance.payout.processed', entityType: 'payout', entityId: payoutId, correlationId,
    }, async () => {
      this.authorization.assert(principal, 'finance.payouts.approve');
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'finance.payouts.process', key,
          request: { payoutId }, organizerId: null,
          operation: async () => {
            await tx.$queryRaw`SELECT id FROM payouts WHERE id = ${payoutId}::uuid FOR UPDATE`;
            const payout = await tx.payout.findUnique({ where: { id: payoutId } });
            if (!payout) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payout not found or outside the authorized scope');
            if (!['APPROVED', 'PROCESSING'].includes(payout.status)) {
              throw new ApiException(HttpStatus.CONFLICT, 'PAYOUT_NOT_OPERATIONAL', 'Only an approved or processing payout can be processed');
            }
            if (!payout.providerPayoutId) {
              throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, 'PAYOUT_PROVIDER_MISSING', 'The payout has no provider transfer reference');
            }
            const { provider } = await resolveTransferProviderForPayout(tx);
            const status = await provider.getTransferStatus(payout.providerPayoutId);
            const target = mapProviderStatus(status.status);
            if (target === 'PAID') {
              const updated = await this.markPaidInside(tx, payout);
              const body = payoutPresenter(updated);
              await this.audit.record(tx, principal, {
                action: 'finance.payout.paid', entityType: 'payout', entityId: payout.id, organizerId: payout.organizerId,
                after: { ...body }, correlationId,
              });
              return { status: HttpStatus.OK, body };
            }
            if (target === 'FAILED') {
              const released = await this.releaseReservationInside(tx, payout, status.failureReason ?? 'Payment provider returned failed');
              const updated = await tx.payout.update({
                where: { id: payout.id },
                data: { status: 'FAILED', providerFailureReason: status.failureReason ?? 'Payment provider returned failed', version: { increment: 1 } },
              });
              const body = payoutPresenter(updated);
              await this.audit.record(tx, principal, {
                action: 'finance.payout.failed', entityType: 'payout', entityId: payout.id, organizerId: payout.organizerId,
                after: { ...body, holdReleased: released }, correlationId,
              });
              return { status: HttpStatus.OK, body };
            }
            const updated = await tx.payout.update({
              where: { id: payout.id },
              data: { status: target as 'PROCESSING' | 'REQUIRES_ACTION', version: { increment: 1 } },
            });
            const body = payoutPresenter(updated);
            await this.audit.record(tx, principal, {
              action: 'finance.payout.processed', entityType: 'payout', entityId: payout.id, organizerId: payout.organizerId,
              after: { ...body, providerStatus: status.status }, correlationId,
            });
            return { status: HttpStatus.OK, body };
          },
        });
        return result.body;
      });
    });
  }

  /**
   * Internal: mark a payout paid — confirmed ONLY by the provider (query or
   * webhook). Never marks PAID from local state alone.
   */
  async markPaid(context: RequestContext, payoutId: string, key: string): Promise<PayoutPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'finance.payout.paid', entityType: 'payout', entityId: payoutId, correlationId,
    }, async () => {
      this.authorization.assert(principal, 'finance.payouts.approve');
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'finance.payouts.mark_paid', key,
          request: { payoutId }, organizerId: null,
          operation: async () => {
            await tx.$queryRaw`SELECT id FROM payouts WHERE id = ${payoutId}::uuid FOR UPDATE`;
            const payout = await tx.payout.findUnique({ where: { id: payoutId } });
            if (!payout) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payout not found or outside the authorized scope');
            if (!['APPROVED', 'PROCESSING', 'REQUIRES_ACTION'].includes(payout.status)) {
              throw new ApiException(HttpStatus.CONFLICT, 'PAYOUT_NOT_PROCESSING', 'Only an approved, processing or requires-action payout can be marked paid');
            }
            if (!payout.providerPayoutId) {
              throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, 'PAYOUT_PROVIDER_MISSING', 'The payout has no provider transfer reference');
            }
            const { provider } = await resolveTransferProviderForPayout(tx);
            const status = await provider.getTransferStatus(payout.providerPayoutId);
            if (status.status === 'failed') {
              const released = await this.releaseReservationInside(tx, payout, status.failureReason ?? 'Payment provider returned failed');
              const updated = await tx.payout.update({
                where: { id: payout.id },
                data: { status: 'FAILED', providerFailureReason: status.failureReason ?? 'Payment provider returned failed', version: { increment: 1 } },
              });
              const body = payoutPresenter(updated);
              await this.audit.record(tx, principal, {
                action: 'finance.payout.failed', entityType: 'payout', entityId: payout.id, organizerId: payout.organizerId,
                after: { ...body, holdReleased: released }, correlationId,
              });
              return { status: HttpStatus.OK, body };
            }
            if (status.status !== 'paid') {
              throw new ApiException(HttpStatus.CONFLICT, 'PAYOUT_NOT_PAID', `Provider reports the transfer as "${status.status}"`);
            }
            const updated = await this.markPaidInside(tx, payout);
            const body = payoutPresenter(updated);
            await this.audit.record(tx, principal, {
              action: 'finance.payout.paid', entityType: 'payout', entityId: payout.id, organizerId: payout.organizerId,
              after: { ...body }, correlationId,
            });
            return { status: HttpStatus.OK, body };
          },
        });
        return result.body;
      });
    });
  }

  /** Internal: reject a pending payout. */
  async reject(context: RequestContext, payoutId: string, input: PayoutRejectInput, key: string): Promise<PayoutPresentation> {
    const { principal, correlationId } = context;
    const parsed = payoutRejectSchema.parse(input);
    return this.audit.captureDenial(principal, {
      action: 'finance.payout.rejected', entityType: 'payout', entityId: payoutId, correlationId,
    }, async () => {
      this.authorization.assert(principal, 'finance.payouts.reject');
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'finance.payouts.reject', key,
          request: { payoutId, reason: parsed.reason }, organizerId: null,
          operation: async () => {
            await tx.$queryRaw`SELECT id FROM payouts WHERE id = ${payoutId}::uuid FOR UPDATE`;
            const payout = await tx.payout.findUnique({ where: { id: payoutId } });
            if (!payout) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payout not found or outside the authorized scope');
            if (payout.status !== 'REQUESTED') {
              throw new ApiException(HttpStatus.CONFLICT, 'PAYOUT_NOT_REQUESTED', 'Only a pending payout request can be rejected');
            }
            const updated = await tx.payout.update({
              where: { id: payout.id },
              data: { status: 'REJECTED', decidedBy: principal.id, version: { increment: 1 } },
            });
            const body = payoutPresenter(updated);
            await this.audit.record(tx, principal, {
              action: 'finance.payout.rejected', entityType: 'payout', entityId: payout.id, organizerId: payout.organizerId,
              after: { ...body, reason: parsed.reason }, correlationId,
            });
            return { status: HttpStatus.OK, body };
          },
        });
        return result.body;
      });
    });
  }

  /** Owner or internal: cancel a REQUESTED payout. */
  async cancel(context: RequestContext, payoutId: string, key: string): Promise<PayoutPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'finance.payout.cancelled', entityType: 'payout', entityId: payoutId, correlationId,
    }, async () => {
      this.authorization.assert(principal, 'finance.payouts.create');
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'finance.payouts.cancel', key,
          request: { payoutId }, organizerId: null,
          operation: async () => {
            await tx.$queryRaw`SELECT id FROM payouts WHERE id = ${payoutId}::uuid FOR UPDATE`;
            const payout = await tx.payout.findUnique({ where: { id: payoutId } });
            if (!payout) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payout not found or outside the authorized scope');
            const owning = payout.requestedBy === principal.id
              && this.authorization.organizerScope(principal, 'finance.payouts.create')?.includes(payout.organizerId);
            if (!principal.isInternal && !owning) {
              throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this payout');
            }
            if (payout.status !== 'REQUESTED') {
              throw new ApiException(HttpStatus.CONFLICT, 'PAYOUT_NOT_REQUESTABLE', 'Only a pending payout request can be cancelled');
            }
            const updated = await tx.payout.update({
              where: { id: payout.id },
              data: { status: 'CANCELLED', decidedBy: principal.id, version: { increment: 1 } },
            });
            const body = payoutPresenter(updated);
            await this.audit.record(tx, principal, {
              action: 'finance.payout.cancelled', entityType: 'payout', entityId: payout.id,
              organizerId: principal.isInternal ? payout.organizerId : null, after: { ...body }, correlationId,
            });
            return { status: HttpStatus.OK, body };
          },
        });
        return result.body;
      });
    });
  }



  /**
   * Finalize a payout as PAID: write the single accounting entry and mark the
   * payout. Idempotent per correlation — a repeated confirmation is a no-op.
   */
  private async markPaidInside(tx: Prisma.TransactionClient, payout: { id: string; organizerId: string; amount: bigint; correlationId: string }) {
    await recordPayoutPaidOnce(tx, payout);
    return tx.payout.update({
      where: { id: payout.id },
      data: { status: 'PAID', version: { increment: 1 } },
    });
  }


  /** Net revenue minus refunds for an organizer (unpaid ledger entries included). */
  private async netAccruedCents(tx: Prisma.TransactionClient, organizerId: string): Promise<bigint> {
    const ledger = await tx.ledgerEntry.findMany({ where: { organizerId }, select: { kind: true, amount: true } });
    const amount = (kind: string) => ledger.filter((row) => row.kind === kind).reduce((sum, row) => sum + row.amount, 0n);
    return amount('NET_REVENUE') - amount('REFUND_ADJUSTMENT');
  }

  /** Committed amounts (REQUESTED/APPROVED/PROCESSING/PAID/REQUIRES_ACTION) excluding one payout. */
  private async committedCentsExcluding(tx: Prisma.TransactionClient, organizerId: string, excludePayoutId: string): Promise<bigint> {
    const rows = await tx.payout.findMany({
      where: { organizerId, id: { not: excludePayoutId }, status: { in: [...PAYOUT_PENDING_STATUSES, 'PAID'] } },
      select: { amount: true },
    });
    return rows.reduce((sum, row) => sum + row.amount, 0n);
  }

  /** Release the reservation in the ledger if one exists (idempotent). Returns true when released. */
  private async releaseReservationInside(
    tx: Prisma.TransactionClient, payout: { id: string; organizerId: string; amount: bigint; correlationId: string }, reason: string,
  ): Promise<boolean> {
    void reason;
    const held = await ledgerHasPayoutState(tx, { organizerId: payout.organizerId, kind: 'PAYOUT_HOLD', correlationId: payout.correlationId });
    if (!held) return false;
    await recordPayoutRelease(tx, {
      organizerId: payout.organizerId, payoutId: payout.id, amount: payout.amount, correlationId: payout.correlationId,
    });
    return true;
  }

  /**
   * Apply a provider transfer event (webhook). Monotonic; terminal states are
   * never regressed. Returns the updated payout or null when the event does
   * not apply. Uses the already-locked payout row.
   */
  async applyTransferEvent(
    tx: Prisma.TransactionClient,
    event: { providerPayoutId: string; event: 'approved' | 'processing' | 'paid' | 'failed' | 'requires_action' },
  ): Promise<{ payoutId: string; before: string; after: string } | null> {
    const payout = await tx.payout.findFirst({ where: { providerPayoutId: event.providerPayoutId } });
    if (!payout) return null;
    const terminal = ['PAID', 'FAILED', 'CANCELLED', 'REJECTED'];
    if (terminal.includes(payout.status)) return null; // terminal states are never regressed
    const before = payout.status;
    if (before === 'REQUESTED' && event.event !== 'approved' && event.event !== 'failed') return null;
    let target: string | null = null;
    if (event.event === 'approved' && before === 'REQUESTED') target = 'APPROVED';
    else if (event.event === 'processing' && ['APPROVED', 'REQUIRES_ACTION'].includes(before)) target = 'PROCESSING';
    else if (event.event === 'processing' && before === 'PROCESSING') target = 'PROCESSING';
    else if (event.event === 'paid' && ['APPROVED', 'PROCESSING', 'REQUIRES_ACTION'].includes(before)) target = 'PAID';
    else if (event.event === 'requires_action' && ['APPROVED', 'PROCESSING'].includes(before)) target = 'REQUIRES_ACTION';
    else if (event.event === 'failed' && ['APPROVED', 'PROCESSING', 'REQUIRES_ACTION', 'REQUESTED'].includes(before)) target = 'FAILED';
    if (!target || target === before) return null;
    const released = target === 'FAILED'
      ? await this.releaseReservationInside(tx, payout, 'Transfer marked failed by provider')
      : false;
    void released;
    if (target === 'PAID') await recordPayoutPaidOnce(tx, payout);
    await tx.payout.update({
      where: { id: payout.id },
      data: {
        status: target,
        ...(target === 'FAILED' ? { providerFailureReason: 'Transfer marked failed by provider' } : {}),
        version: { increment: 1 },
      },
    });
    return { payoutId: payout.id, before, after: target };
  }

  private resolveOrganizerId(principal: Principal, requested?: string): string {
    const settlementsScope = this.authorization.organizerScope(principal, 'finance.settlements.read');
    const createScope = this.authorization.organizerScope(principal, 'finance.payouts.create');
    const allowed = [...new Set([...(settlementsScope ?? []), ...(createScope ?? [])])];
    if (principal.isInternal) {
      if (!requested) throw new ApiException(HttpStatus.BAD_REQUEST, 'ORGANIZER_REQUIRED', 'An organizerId is required to scope finance operations');
      return requested;
    }
    if (!requested) {
      if (allowed.length === 0) throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this organizer');
      return allowed[0]!;
    }
    if (!allowed.includes(requested)) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this organizer');
    }
    return requested;
  }

  private async balanceInside(tx: Prisma.TransactionClient, organizerId: string): Promise<{ availableCents: number }> {
    const ledger = await tx.ledgerEntry.findMany({ where: { organizerId }, select: { kind: true, amount: true } });
    const amount = (kind: string) => ledger.filter((row) => row.kind === kind).reduce((sum, row) => sum + row.amount, 0n);
    const net = amount('NET_REVENUE');
    const refunds = amount('REFUND_ADJUSTMENT');
    const netAccrued = net - refunds;
    const payoutRows = await tx.payout.findMany({
      where: { organizerId, status: { in: [...PAYOUT_PENDING_STATUSES, 'PAID'] } },
      select: { amount: true },
    });
    const committed = payoutRows.reduce((sum, row) => sum + row.amount, 0n);
    const available = netAccrued > committed ? netAccrued - committed : 0n;
    return { availableCents: Number(available) };
  }
}
