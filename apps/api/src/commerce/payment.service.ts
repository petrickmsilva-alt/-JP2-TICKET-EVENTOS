import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@jp2/database';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { AuthorizationService } from '../identity/authorization.service';
import type { Principal } from '../identity/principal';
import { CrmService } from '../crm/crm.service';
import { recordPaymentConfirmation } from '../finance/ledger';
import { CommerceCryptoService } from './crypto.service';
import { MercadoPagoClient } from './mercado-pago.client';
import { mercadoPagoSettings } from './mercado-pago.config';
import type { MercadoPagoOrder } from './mercado-pago.types';
import {
  verifyMercadoPagoOrder,
  type PaymentVerification,
} from './payment-verification';

const paymentInclude = {
  order: { include: { items: true, tickets: true } },
} satisfies Prisma.PaymentInclude;

type PaymentWithOrder = Prisma.PaymentGetPayload<{ include: typeof paymentInclude }>;
type CommerceSource = 'CHECKOUT' | 'WEBHOOK' | 'BUYER_REFRESH' | 'EXPIRATION' | 'RECONCILIATION';

interface ReconcileOptions {
  source: CommerceSource;
  correlationId: string;
  allowReviewClearance?: boolean;
  sellerId: string;
  expectedMode: 'TEST' | 'LIVE';
}

export interface ReconcileResult {
  ignored: boolean;
  orderId: string;
  orderStatus: string;
  paymentStatus: string;
  detailCode: string;
}

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly provider: MercadoPagoClient,
    private readonly crypto: CommerceCryptoService,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly crm: CrmService,
  ) {}

  async refreshForBuyer(principal: Principal, orderId: string, correlationId: string): Promise<ReconcileResult> {
    const access = await this.orderAccess(principal, orderId, 'payments.read');
    if (access.buyerUserId !== principal.id) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'BUYER_OWNERSHIP_REQUIRED', 'Only the buyer can refresh this checkout');
    }
    return this.reconcile(orderId, { source: 'BUYER_REFRESH', correlationId });
  }

  async reconcileAsStaff(principal: Principal, orderId: string, correlationId: string): Promise<ReconcileResult> {
    const access = await this.orderAccess(principal, orderId, 'payments.reconcile');
    const result = await this.reconcile(orderId, {
      source: 'RECONCILIATION', correlationId, allowReviewClearance: true,
    });
    await this.database.withPrincipal(principal, (tx) => this.audit.record(tx, principal, {
      action: 'payments.reconciled', entityType: 'order', entityId: orderId,
      organizerId: access.organizerId, after: result, correlationId,
    }));
    return result;
  }

  async reconcileResource(
    resourceId: string,
    options: { source: 'WEBHOOK'; correlationId: string },
  ): Promise<ReconcileResult> {
    const settings = mercadoPagoSettings({ webhook: true });
    const remote = await this.provider.getOrder(resourceId);
    if (remote.id !== resourceId) {
      throw new ApiException(HttpStatus.BAD_GATEWAY, 'PROVIDER_ORDER_ID_MISMATCH', 'Provider GET returned a different order ID');
    }
    const payment = await this.database.withSystem((tx) => tx.payment.findFirst({ where: {
      OR: [{ providerOrderId: resourceId }, { externalReference: remote.external_reference }],
    }, include: paymentInclude }));
    if (!payment || payment.isFictitious || payment.order.isFictitious) {
      return { ignored: true, orderId: '', orderStatus: 'IGNORED', paymentStatus: 'IGNORED', detailCode: 'NO_LOCAL_ORDER' };
    }
    if (payment.providerMode !== (settings.liveMode ? 'LIVE' : 'TEST')) {
      return this.markReviewExisting(payment.orderId, payment.id, 'PAYMENT_MODE_MISMATCH', options);
    }
    return this.applyRemote(payment.orderId, remote, {
      ...options, sellerId: settings.sellerId, expectedMode: settings.liveMode ? 'LIVE' : 'TEST',
    });
  }

  async reconcileDue(limit = 10): Promise<{ examined: number; failures: number; skipped: boolean }> {
    try { mercadoPagoSettings(); } catch { return { examined: 0, failures: 0, skipped: true }; }
    const now = Date.now();
    const candidates = await this.database.withSystem((tx) => tx.payment.findMany({ where: {
      isFictitious: false,
      OR: [
        { status: 'PENDING', OR: [{ lastVerifiedAt: null }, { lastVerifiedAt: { lt: new Date(now - 60_000) } }] },
        { status: 'CREATED', lastProviderAttemptAt: { not: null } },
        { status: 'CREATING', updatedAt: { lt: new Date(now - 5 * 60_000) } },
        { status: 'NEEDS_REVIEW', statusDetail: { in: ['PAYMENT_OUTCOME_UNKNOWN', 'PROVIDER_ORDER_NOT_FOUND'] }, updatedAt: { lt: new Date(now - 60_000) } },
      ],
    }, select: { orderId: true }, orderBy: { updatedAt: 'asc' }, take: Math.min(50, Math.max(1, limit)) }));
    let failures = 0;
    for (const candidate of candidates) {
      try {
        await this.reconcile(candidate.orderId, { source: 'RECONCILIATION', correlationId: randomUUID() });
      } catch (error) {
        failures += 1;
        this.logger.warn(JSON.stringify({
          event: 'payment.reconciliation_failed', orderId: candidate.orderId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        }));
      }
    }
    return { examined: candidates.length, failures, skipped: false };
  }

  private async reconcile(orderId: string, options: { source: CommerceSource; correlationId: string; allowReviewClearance?: boolean }): Promise<ReconcileResult> {
    const settings = mercadoPagoSettings();
    const payment = await this.database.withSystem((tx) => tx.payment.findUnique({
      where: { orderId }, include: paymentInclude,
    }));
    if (!payment) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payment not found');
    if (payment.isFictitious || payment.order.isFictitious) {
      return { ignored: true, orderId, orderStatus: payment.order.status, paymentStatus: payment.status, detailCode: 'FICTITIOUS_PAYMENT_LOCKED' };
    }
    const expectedMode = settings.liveMode ? 'LIVE' : 'TEST';
    if (payment.providerMode !== expectedMode) {
      return this.markReviewExisting(orderId, payment.id, 'PAYMENT_MODE_MISMATCH', options);
    }
    let remote: MercadoPagoOrder;
    if (payment.providerOrderId) {
      remote = await this.provider.getOrder(payment.providerOrderId);
    } else {
      const matches = await this.provider.searchByExternalReference(payment.externalReference, payment.createdAt);
      if (matches.length !== 1) {
        return this.markReviewExisting(orderId, payment.id,
          matches.length === 0 ? 'PROVIDER_ORDER_NOT_FOUND' : 'PROVIDER_ORDER_AMBIGUOUS',
          options);
      }
      remote = await this.provider.getOrder(matches[0]!.id);
    }
    return this.applyRemote(orderId, remote, {
      ...options, sellerId: settings.sellerId, expectedMode,
    });
  }

  private async applyRemote(orderId: string, remote: MercadoPagoOrder, options: ReconcileOptions): Promise<ReconcileResult> {
    try {
      const result = await this.database.withSystem((tx) => this.applyRemoteLocked(tx, orderId, remote, options));
      if (result.orderStatus === 'CANCELLED' || result.orderStatus === 'EXPIRED') {
        // Fire the CRM automation trigger after the transaction commits —
        // the run is keyed on the order so repeated verification attempts
        // never enqueue duplicate executions.
        await this.fireOrderCancelledTrigger(orderId, options.correlationId);
      }
      return result;
    } catch (error) {
      if (error instanceof ApiException && ['INVENTORY_CONFIRMATION_FAILED', 'INVENTORY_RELEASE_FAILED'].includes(error.code)) {
        return this.markReviewExisting(orderId, '', error.code, { ...options, source: options.source });
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.markReviewExisting(orderId, '', 'PROVIDER_OR_CREDENTIAL_ID_CONFLICT', options);
      }
      throw error;
    }
  }

  private async applyRemoteLocked(
    tx: Prisma.TransactionClient,
    orderId: string,
    remote: MercadoPagoOrder,
    options: ReconcileOptions,
  ): Promise<ReconcileResult> {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM payments WHERE order_id = ${orderId}::uuid FOR UPDATE`;
    const payment = await tx.payment.findUnique({ where: { orderId }, include: paymentInclude });
    if (!payment) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payment not found');
    const order = payment.order;
    if (payment.isFictitious || order.isFictitious) {
      return { ignored: true, orderId, orderStatus: order.status, paymentStatus: payment.status, detailCode: 'FICTITIOUS_PAYMENT_LOCKED' };
    }
    const verification = verifyMercadoPagoOrder(remote, {
      externalReference: payment.externalReference,
      providerOrderId: payment.providerOrderId,
      providerPaymentId: payment.providerPaymentId,
      amount: payment.amount,
      currencyCode: payment.currencyCode,
      sellerId: options.sellerId,
    });
    if (payment.providerMode !== options.expectedMode
      || (remote.live_mode !== undefined && remote.live_mode !== (options.expectedMode === 'LIVE'))) {
      return this.reviewLocked(tx, payment, { ...verification, kind: 'NEEDS_REVIEW', detailCode: 'PAYMENT_MODE_MISMATCH' }, options);
    }
    if (verification.kind === 'NEEDS_REVIEW') return this.reviewLocked(tx, payment, verification, options);

    const locallyApproved = order.status === 'PAID' || payment.status === 'APPROVED';
    if (locallyApproved) {
      if (order.status !== 'PAID' || payment.status !== 'APPROVED' || order.inventoryStatus !== 'CONFIRMED') {
        return this.reviewLocked(tx, payment, { ...verification, kind: 'NEEDS_REVIEW', detailCode: 'LOCAL_APPROVAL_STATE_MISMATCH' }, options);
      }
      if (verification.kind !== 'APPROVED') {
        return this.reviewLocked(tx, payment, { ...verification, kind: 'NEEDS_REVIEW', detailCode: 'APPROVED_STATUS_REGRESSION' }, options);
      }
      if (!this.ticketsMatchOrder(payment)) {
        return this.reviewLocked(tx, payment, { ...verification, kind: 'NEEDS_REVIEW', detailCode: 'TICKET_ISSUANCE_STATE_MISMATCH' }, options);
      }
      await tx.payment.update({ where: { id: payment.id }, data: {
        lastVerifiedAt: new Date(), statusDetail: verification.detailCode, version: { increment: 1 },
      } });
      await this.appendObservation(tx, payment, remote, verification, options);
      return this.result(orderId, order.status, payment.status, verification.detailCode);
    }

    const inReview = order.status === 'PAYMENT_REVIEW' || payment.status === 'NEEDS_REVIEW';
    if (inReview) {
      const canClear = options.allowReviewClearance === true || payment.statusDetail === 'PAYMENT_OUTCOME_UNKNOWN'
        || (payment.statusDetail === 'PROVIDER_ORDER_NOT_FOUND' && !payment.providerOrderId);
      if (canClear && verification.kind === 'APPROVED' && order.inventoryStatus === 'RESERVED') {
        return this.approveLocked(tx, payment, remote, verification, options);
      }
      if (canClear && verification.kind === 'PENDING' && order.inventoryStatus === 'RESERVED'
        && ['PENDING_PAYMENT', 'PAYMENT_REVIEW'].includes(order.status)) {
        await tx.payment.update({ where: { id: payment.id }, data: this.pendingUpdate(payment, verification) });
        await tx.order.update({ where: { id: orderId }, data: { status: 'PENDING_PAYMENT', version: { increment: 1 } } });
        await this.appendObservation(tx, payment, remote, verification, options);
        return this.result(orderId, 'PENDING_PAYMENT', 'PENDING', verification.detailCode);
      }
      await tx.payment.update({ where: { id: payment.id }, data: { lastVerifiedAt: new Date(), version: { increment: 1 } } });
      await this.appendObservation(tx, payment, remote, verification, options, 'IGNORED', `EXISTING_REVIEW_HELD/${verification.detailCode}`);
      return this.result(orderId, order.status, payment.status, payment.statusDetail ?? 'EXISTING_REVIEW_HELD');
    }

    if (order.status === 'PENDING_PAYMENT' && order.inventoryStatus === 'RESERVED'
      && ['CREATED', 'CREATING', 'PENDING'].includes(payment.status)) {
      if (verification.kind === 'APPROVED') return this.approveLocked(tx, payment, remote, verification, options);
      if (verification.kind === 'PENDING') {
        if (order.expiresAt <= new Date()) {
          return this.reviewLocked(tx, payment, { ...verification, kind: 'NEEDS_REVIEW', detailCode: 'RESERVATION_EXPIRED_PROVIDER_PENDING' }, options);
        }
        await tx.payment.update({ where: { id: payment.id }, data: this.pendingUpdate(payment, verification) });
        await this.appendObservation(tx, payment, remote, verification, options);
        return this.result(orderId, order.status, 'PENDING', verification.detailCode);
      }
      if (['FAILED', 'CANCELLED', 'EXPIRED'].includes(verification.kind)) {
        return this.releaseLocked(tx, payment, remote, verification, options);
      }
    }

    if (['CANCELLED', 'EXPIRED'].includes(order.status) && order.inventoryStatus === 'RELEASED') {
      if (verification.kind === 'APPROVED') {
        return this.reviewLocked(tx, payment, { ...verification, kind: 'NEEDS_REVIEW', detailCode: 'PAYMENT_AFTER_RESERVATION_RELEASE' }, options);
      }
      if (verification.kind === 'PENDING') {
        return this.reviewLocked(tx, payment, { ...verification, kind: 'NEEDS_REVIEW', detailCode: 'RELEASED_ORDER_PROVIDER_PENDING' }, options);
      }
      await tx.payment.update({ where: { id: payment.id }, data: {
        status: verification.kind, statusDetail: verification.detailCode, lastVerifiedAt: new Date(),
        providerOrderId: payment.providerOrderId ?? verification.providerOrderId,
        providerPaymentId: payment.providerPaymentId ?? verification.providerPaymentId,
        version: { increment: 1 },
      } });
      await this.appendObservation(tx, payment, remote, verification, options);
      return this.result(orderId, order.status, verification.kind, verification.detailCode);
    }

    return this.reviewLocked(tx, payment, { ...verification, kind: 'NEEDS_REVIEW', detailCode: 'LOCAL_ORDER_STATE_UNSUPPORTED' }, options);
  }

  private async approveLocked(
    tx: Prisma.TransactionClient,
    payment: PaymentWithOrder,
    remote: MercadoPagoOrder,
    verification: PaymentVerification,
    options: ReconcileOptions,
  ): Promise<ReconcileResult> {
    const order = payment.order;
    const itemTotal = order.items.reduce((sum, item) => sum + item.totalAmount, 0n);
    if (order.saleMode !== 'OWN_EVENT' || order.currencyCode !== 'BRL' || payment.currencyCode !== 'BRL'
      || order.totalAmount !== payment.amount || itemTotal !== order.totalAmount || order.items.length === 0
      || order.tickets.length > 0 || verification.providerPaymentId === null) {
      return this.reviewLocked(tx, payment, { ...verification, kind: 'NEEDS_REVIEW', detailCode: 'LOCAL_APPROVAL_PRECONDITION_FAILED' }, options);
    }
    for (const item of order.items) {
      const changed = await tx.$executeRaw`UPDATE ticket_inventories SET
        reserved_quantity = reserved_quantity - ${item.quantity}, sold_quantity = sold_quantity + ${item.quantity},
        version = version + 1, updated_at = now()
        WHERE ticket_batch_id = ${item.ticketBatchId}::uuid AND event_id = ${item.eventId}::uuid
        AND organizer_id = ${item.organizerId}::uuid AND sector_id = ${item.sectorId}::uuid
        AND reserved_quantity >= ${item.quantity} AND sold_quantity + ${item.quantity} <= total_quantity`;
      if (changed !== 1) throw new ApiException(HttpStatus.CONFLICT, 'INVENTORY_CONFIRMATION_FAILED', 'Reserved inventory changed before confirmation');
    }
    const sectors = new Map<string, number>();
    for (const item of order.items) sectors.set(item.sectorId, (sectors.get(item.sectorId) ?? 0) + item.quantity);
    for (const [sectorId, quantity] of sectors) {
      const changed = await tx.$executeRaw`UPDATE sector_inventories SET
        reserved_quantity = reserved_quantity - ${quantity}, sold_quantity = sold_quantity + ${quantity}, updated_at = now()
        WHERE sector_id = ${sectorId}::uuid AND event_id = ${order.eventId}::uuid AND organizer_id = ${order.organizerId}::uuid
        AND reserved_quantity >= ${quantity} AND sold_quantity + ${quantity} <= capacity`;
      if (changed !== 1) throw new ApiException(HttpStatus.CONFLICT, 'INVENTORY_CONFIRMATION_FAILED', 'Reserved sector capacity changed before confirmation');
    }

    const now = new Date();
    await tx.order.update({ where: { id: order.id }, data: {
      status: 'PAID', inventoryStatus: 'CONFIRMED', paidAt: now, version: { increment: 1 },
    } });
    await tx.payment.update({ where: { id: payment.id }, data: {
      status: 'APPROVED', statusDetail: verification.detailCode,
      providerOrderId: verification.providerOrderId, providerPaymentId: verification.providerPaymentId,
      paidAt: now, lastVerifiedAt: now, version: { increment: 1 },
    } });
    const tickets = order.items.flatMap((item) => Array.from({ length: item.quantity }, (_, index) => {
      const credential = this.crypto.newCredential();
      return {
        orderId: order.id, orderItemId: item.id, organizerId: order.organizerId,
        eventId: order.eventId, sectorId: item.sectorId, ticketBatchId: item.ticketBatchId,
        ticketSequence: index + 1, currentHolderUserId: order.buyerUserId,
        credentialHash: this.crypto.hash(credential), credentialEncrypted: this.crypto.encrypt(credential),
      };
    }));
    await tx.ticket.createMany({ data: tickets });
    await recordPaymentConfirmation(tx, {
      orderId: order.id, eventId: order.eventId, organizerId: order.organizerId,
      totalAmount: order.totalAmount, currencyCode: order.currencyCode,
      correlationId: options.correlationId,
    });
    await this.appendObservation(tx, payment, remote, verification, options);
    return this.result(order.id, 'PAID', 'APPROVED', verification.detailCode);
  }

  private async fireOrderCancelledTrigger(orderId: string, correlationId: string): Promise<void> {
    try {
      const order = await this.database.withSystem((tx) => tx.order.findUnique({
        where: { id: orderId },
        select: { eventId: true, organizerId: true, buyerUserId: true, campaignCode: true },
      }));
      if (!order) return;
      await this.crm.enqueueTrigger('order_cancelled', {
        orderId, eventId: order.eventId, organizerId: order.organizerId, buyerUserId: order.buyerUserId,
        campaignCode: order.campaignCode ?? null,
      }, correlationId, null);
    } catch (error) {
      this.logger.warn(JSON.stringify({
        event: 'payment.order_cancelled_trigger_failed', orderId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      }));
    }
  }

  private async releaseLocked(
    tx: Prisma.TransactionClient,
    payment: PaymentWithOrder,
    remote: MercadoPagoOrder,
    verification: PaymentVerification,
    options: ReconcileOptions,
  ): Promise<ReconcileResult> {
    const order = payment.order;
    if (order.tickets.length > 0) {
      return this.reviewLocked(tx, payment, { ...verification, kind: 'NEEDS_REVIEW', detailCode: 'RELEASE_WITH_ISSUED_TICKETS_BLOCKED' }, options);
    }
    for (const item of order.items) {
      const changed = await tx.$executeRaw`UPDATE ticket_inventories SET reserved_quantity = reserved_quantity - ${item.quantity}, version = version + 1, updated_at = now()
        WHERE ticket_batch_id = ${item.ticketBatchId}::uuid AND event_id = ${item.eventId}::uuid
        AND organizer_id = ${item.organizerId}::uuid AND sector_id = ${item.sectorId}::uuid AND reserved_quantity >= ${item.quantity}`;
      if (changed !== 1) throw new ApiException(HttpStatus.CONFLICT, 'INVENTORY_RELEASE_FAILED', 'Reserved inventory changed before release');
    }
    const sectors = new Map<string, number>();
    for (const item of order.items) sectors.set(item.sectorId, (sectors.get(item.sectorId) ?? 0) + item.quantity);
    for (const [sectorId, quantity] of sectors) {
      const changed = await tx.$executeRaw`UPDATE sector_inventories SET reserved_quantity = reserved_quantity - ${quantity}, updated_at = now()
        WHERE sector_id = ${sectorId}::uuid AND event_id = ${order.eventId}::uuid AND organizer_id = ${order.organizerId}::uuid
        AND reserved_quantity >= ${quantity}`;
      if (changed !== 1) throw new ApiException(HttpStatus.CONFLICT, 'INVENTORY_RELEASE_FAILED', 'Reserved sector capacity changed before release');
    }
    const orderStatus = verification.kind === 'EXPIRED' ? 'EXPIRED' : 'CANCELLED';
    await tx.order.update({ where: { id: order.id }, data: { status: orderStatus, inventoryStatus: 'RELEASED', version: { increment: 1 } } });
    await tx.payment.update({ where: { id: payment.id }, data: {
      status: verification.kind, statusDetail: verification.detailCode, lastVerifiedAt: new Date(),
      providerOrderId: payment.providerOrderId ?? verification.providerOrderId,
      providerPaymentId: payment.providerPaymentId ?? verification.providerPaymentId,
      version: { increment: 1 },
    } });
    await this.appendObservation(tx, payment, remote, verification, options);
    return this.result(order.id, orderStatus, verification.kind, verification.detailCode);
  }

  private async reviewLocked(
    tx: Prisma.TransactionClient,
    payment: PaymentWithOrder,
    verification: PaymentVerification,
    options: ReconcileOptions,
  ): Promise<ReconcileResult> {
    await tx.payment.update({ where: { id: payment.id }, data: {
      status: 'NEEDS_REVIEW', statusDetail: verification.detailCode.slice(0, 120),
      lastVerifiedAt: new Date(), version: { increment: 1 },
    } });
    await tx.order.update({ where: { id: payment.orderId }, data: { status: 'PAYMENT_REVIEW', version: { increment: 1 } } });
    await this.appendObservation(tx, payment, null, verification, options);
    return this.result(payment.orderId, 'PAYMENT_REVIEW', 'NEEDS_REVIEW', verification.detailCode);
  }

  private pendingUpdate(payment: PaymentWithOrder, verification: PaymentVerification) {
    return {
      status: 'PENDING', statusDetail: verification.detailCode, lastVerifiedAt: new Date(),
      providerOrderId: payment.providerOrderId ?? verification.providerOrderId,
      providerPaymentId: payment.providerPaymentId ?? verification.providerPaymentId,
      version: { increment: 1 },
    };
  }

  private async appendObservation(
    tx: Prisma.TransactionClient,
    payment: PaymentWithOrder,
    remote: MercadoPagoOrder | null,
    verification: PaymentVerification,
    options: ReconcileOptions,
    forcedOutcome?: string,
    forcedDetail?: string,
  ): Promise<void> {
    const pix = remote && remote.transactions.payments.length === 1 ? remote.transactions.payments[0] : undefined;
    await tx.paymentEvent.createMany({ data: [{
      paymentId: payment.id, orderId: payment.orderId, organizerId: payment.organizerId,
      source: options.source, outcome: forcedOutcome ?? verification.kind,
      providerStatus: remote?.status ?? verification.providerStatus,
      providerStatusDetail: remote
        ? `${remote.status_detail}/${pix?.status_detail ?? 'PAYMENT_MISSING'}`.slice(0, 240)
        : verification.providerStatusDetail,
      providerOrderId: verification.providerOrderId, providerPaymentId: verification.providerPaymentId,
      amount: payment.amount, currencyCode: payment.currencyCode,
      providerAmount: verification.providerAmount, providerCurrencyCode: verification.providerCurrencyCode,
      detailCode: (forcedDetail ?? verification.detailCode).slice(0, 120),
      observationHash: verification.observationHash, correlationId: options.correlationId,
    }], skipDuplicates: true });
  }

  private ticketsMatchOrder(payment: PaymentWithOrder): boolean {
    return payment.order.items.every((item) => {
      const sequences = payment.order.tickets.filter((ticket) => ticket.orderItemId === item.id)
        .map((ticket) => ticket.ticketSequence).sort((a, b) => a - b);
      return sequences.length === item.quantity && sequences.every((sequence, index) => sequence === index + 1);
    }) && payment.order.tickets.length === payment.order.items.reduce((sum, item) => sum + item.quantity, 0);
  }

  private async markReviewExisting(
    orderId: string,
    paymentId: string,
    detailCode: string,
    options: { source: CommerceSource; correlationId: string },
  ): Promise<ReconcileResult> {
    return this.database.withSystem(async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM payments WHERE order_id = ${orderId}::uuid FOR UPDATE`;
      const payment = await tx.payment.findUnique({ where: { orderId }, include: paymentInclude });
      if (!payment || (paymentId && payment.id !== paymentId)) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payment not found');
      await tx.payment.update({ where: { id: payment.id }, data: {
        status: 'NEEDS_REVIEW', statusDetail: detailCode.slice(0, 120), version: { increment: 1 },
      } });
      await tx.order.update({ where: { id: orderId }, data: { status: 'PAYMENT_REVIEW', version: { increment: 1 } } });
      await tx.paymentEvent.create({ data: {
        paymentId: payment.id, orderId, organizerId: payment.organizerId, source: options.source,
        outcome: 'NEEDS_REVIEW', amount: payment.amount, currencyCode: payment.currencyCode,
        detailCode: detailCode.slice(0, 120), correlationId: options.correlationId,
      } });
      return this.result(orderId, 'PAYMENT_REVIEW', 'NEEDS_REVIEW', detailCode);
    });
  }

  private async orderAccess(principal: Principal, orderId: string, permission: string) {
    this.authorization.assert(principal, permission);
    const order = await this.database.withPrincipal(principal, (tx) => tx.order.findUnique({
      where: { id: orderId }, select: { buyerUserId: true, organizerId: true },
    }));
    if (!order) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Order not found or outside the authorized scope');
    if (order.buyerUserId !== principal.id) this.authorization.assert(principal, permission, order.organizerId);
    return order;
  }

  private result(orderId: string, orderStatus: string, paymentStatus: string, detailCode: string): ReconcileResult {
    return { ignored: false, orderId, orderStatus, paymentStatus, detailCode };
  }
}

