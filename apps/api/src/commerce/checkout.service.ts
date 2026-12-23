import { HttpStatus, Injectable } from '@nestjs/common';
import { createOrderSchema, type CreateOrderInput } from '@jp2/contracts';
import { Prisma } from '@jp2/database';
import { z } from 'zod';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { IdempotencyService } from '../idempotency/idempotency.service';
import type { Principal } from '../identity/principal';
import { CommerceCryptoService } from './crypto.service';
import { CrmService } from '../crm/crm.service';
import { buyerEventMaxQuantity } from '../finance/finance.config';
import { MercadoPagoClient, MercadoPagoClientError } from './mercado-pago.client';
import { mercadoPagoSettings, reservationMinutes, type MercadoPagoSettings } from './mercado-pago.config';
import { decimalToCents } from './mercado-pago.types';
import { presentOrder } from './order.presenter';

interface Reservation {
  order: {
    id: string; eventId: string; organizerId: string; totalAmount: bigint; expiresAt: Date;
    isFictitious: boolean;
  };
  buyer: { email: string; fullName: string };
  event: { title: string; isFictitious: boolean };
  settings: MercadoPagoSettings | null;
}

interface LocalCheckoutBody {
  orderId: string;
  paymentId: string | null;
  fictitious: boolean;
}

const storedPixSchema = z.object({
  qrCode: z.string().min(16).max(8_192).optional(),
  qrCodeBase64: z.string().max(2_000_000).optional(),
}).strict();

@Injectable()
export class CheckoutService {
  constructor(
    private readonly database: DatabaseService,
    private readonly provider: MercadoPagoClient,
    private readonly crypto: CommerceCryptoService,
    private readonly idempotency: IdempotencyService,
    private readonly crm: CrmService,
  ) {}

  async create(
    principal: Principal,
    rawInput: unknown,
    key: string,
    correlationId: string,
  ): Promise<Record<string, unknown>> {
    const input = createOrderSchema.parse(rawInput);
    if (!principal.profileTypes.includes('BUYER')) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'BUYER_PROFILE_REQUIRED', 'A buyer profile is required for checkout');
    }
    if (principal.mfaEnabled && !principal.mfaVerifiedAt) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'MFA_REQUIRED', 'Verify MFA before checkout');
    }

    // The local idempotency record commits before the provider call. Retries load
    // the same payment and reuse its persisted provider idempotency key.
    const local = await this.database.withPrincipal(principal, (tx) => this.idempotency.run<LocalCheckoutBody>({
      tx, principal, endpoint: 'orders.create', key, request: input,
      operation: async () => {
        const reservation = await this.reserve(tx, principal, input, reservationMinutes());
        if (reservation.event.isFictitious) {
          return { status: HttpStatus.CREATED, body: {
            orderId: reservation.order.id, paymentId: null, fictitious: true,
          } };
        }
        const settings = reservation.settings!;
        const payment = await tx.payment.create({ data: {
          orderId: reservation.order.id,
          organizerId: reservation.order.organizerId,
          providerMode: settings.liveMode ? 'LIVE' : 'TEST',
          isFictitious: false,
          externalReference: `jp2_${reservation.order.id.replaceAll('-', '')}`,
          idempotencyKey: this.crypto.newIdempotencyKey('jp2pix'),
          amount: reservation.order.totalAmount,
          currencyCode: 'BRL',
          expiresAt: reservation.order.expiresAt,
        } });
        return { status: HttpStatus.CREATED, body: {
          orderId: reservation.order.id, paymentId: payment.id, fictitious: false,
        } };
      },
    }));

    if (input.campaignCode) {
      // Campaign attribution runs outside the reservation tx in an internal
      // context (RLS allows orders UPDATE only internally); a retry re-sets it.
      await this.database.withSystem((tx) => tx.order.update({ where: { id: local.body.orderId }, data: { campaignCode: input.campaignCode! } }));
    }

    // Automation triggers fire only for genuinely new orders (never on replayed
    // idempotency results, never for fictitious reservations). Best-effort.
    if (!local.replayed && !local.body.fictitious) {
      await this.crm.enqueueTrigger('order_created', { orderId: local.body.orderId, buyerUserId: principal.id, campaignCode: input.campaignCode ?? null }, correlationId, principal.id);
    }

    if (local.body.fictitious) {
      const order = await this.loadOwnOrder(principal, local.body.orderId);
      return { order: presentOrder(order), payment: {
        status: 'CREATED', mode: 'FICTITIOUS', confirmation: 'SYNTHETIC_RESERVATION_ONLY',
      } };
    }
    return this.ensurePix(principal, local.body.orderId, local.body.paymentId!, correlationId);
  }

  private async ensurePix(
    principal: Principal,
    orderId: string,
    paymentId: string,
    correlationId: string,
  ): Promise<Record<string, unknown>> {
    const existing = await this.loadOwnOrder(principal, orderId);
    const payment = existing.payment;
    if (!payment || payment.id !== paymentId || existing.isFictitious || payment.isFictitious) {
      throw new ApiException(HttpStatus.CONFLICT, 'CHECKOUT_STATE_INVALID', 'The local checkout state is invalid');
    }
    if (payment.status === 'NEEDS_REVIEW') {
      throw new ApiException(HttpStatus.CONFLICT, 'PAYMENT_RECONCILIATION_REQUIRED', 'Do not retry checkout; payment reconciliation is required');
    }
    if (payment.status === 'CREATING') {
      throw new ApiException(HttpStatus.CONFLICT, 'PAYMENT_CREATION_IN_PROGRESS', 'The original Pix creation is still in progress');
    }
    if (!['CREATED', 'PENDING'].includes(payment.status) || ['CANCELLED', 'EXPIRED', 'PAID', 'PAYMENT_FAILED', 'PAYMENT_REVIEW'].includes(existing.status)) {
      throw new ApiException(HttpStatus.CONFLICT, 'CHECKOUT_NOT_RETRYABLE', 'This checkout cannot be retried; create a new order if appropriate');
    }

    if (payment.providerOrderId && payment.pixQrCodeEncrypted) {
      return this.presentStoredPix(existing);
    }
    if (payment.providerOrderId || payment.status !== 'CREATED') {
      throw new ApiException(HttpStatus.CONFLICT, 'PAYMENT_RECONCILIATION_REQUIRED', 'The provider outcome is incomplete; reconciliation is required');
    }

    const settings = mercadoPagoSettings();
    const claim = await this.database.withSystem((tx) => tx.payment.updateMany({
      where: { id: payment.id, status: 'CREATED', providerOrderId: null },
      data: { status: 'CREATING', lastProviderAttemptAt: new Date(), version: { increment: 1 } },
    }));
    if (claim.count !== 1) {
      throw new ApiException(HttpStatus.CONFLICT, 'PAYMENT_CREATION_IN_PROGRESS', 'Another checkout attempt claimed this payment');
    }

    try {
      const remote = await this.provider.createPixOrder({
        externalReference: payment.externalReference,
        idempotencyKey: payment.idempotencyKey,
        amount: payment.amount,
        expiresAt: payment.expiresAt!,
        description: `Masterplay · ${existing.event!.title}`.slice(0, 150),
        payer: { email: existing.buyer.email, fullName: existing.buyer.fullName },
      });
      const pix = this.validateCreateResponse(remote, existing, settings);
      const qr = {
        qrCode: pix.payment_method.qr_code,
        qrCodeBase64: pix.payment_method.qr_code_base64,
      };
      const ticketUrl = pix.payment_method.ticket_url ?? null;
      await this.database.withSystem(async (tx) => {
        await tx.payment.update({ where: { id: payment.id }, data: {
          providerOrderId: remote.id,
          providerPaymentId: pix.id,
          status: 'PENDING',
          // A create response is never proof of payment, even if it says approved.
          statusDetail: `CREATE_RESPONSE_ONLY/${remote.status}/${pix.status_detail}`,
          pixQrCodeEncrypted: this.crypto.encrypt(JSON.stringify(qr)),
          pixTicketUrlEncrypted: ticketUrl ? this.crypto.encrypt(ticketUrl) : null,
          version: { increment: 1 },
        } });
        await tx.paymentEvent.create({ data: {
          paymentId: payment.id, orderId, organizerId: payment.organizerId,
          source: 'CHECKOUT', outcome: 'PENDING', providerStatus: remote.status,
          providerStatusDetail: pix.status_detail, providerOrderId: remote.id, providerPaymentId: pix.id,
          amount: payment.amount, currencyCode: payment.currencyCode,
          providerAmount: decimalToCents(pix.amount), providerCurrencyCode: remote.currency ?? remote.currency_code ?? pix.currency ?? pix.currency_code ?? null,
          detailCode: 'PROVIDER_CREATE_RESPONSE_NOT_CONFIRMATION', correlationId,
        } });
      });
      const order = await this.loadOwnOrder(principal, orderId);
      return {
        order: presentOrder(order),
        payment: {
          id: payment.id, status: 'PENDING', mode: settings.liveMode ? 'LIVE' : 'TEST',
          qrCode: qr.qrCode ?? null, qrCodeBase64: qr.qrCodeBase64 ?? null, ticketUrl,
          expiresAt: payment.expiresAt,
          confirmation: 'SERVER_RECONCILIATION_REQUIRED',
        },
        correlationId,
      };
    } catch (error) {
      if (error instanceof MercadoPagoClientError && !error.unknownOutcome) {
        await this.releaseAfterDefiniteFailure(orderId, payment.id, error.code, correlationId);
        throw new ApiException(HttpStatus.BAD_GATEWAY, 'PAYMENT_PROVIDER_ERROR', 'The Pix was not created. The reservation was released; no sale was confirmed.', { cause: error });
      }
      const detail = error instanceof MercadoPagoClientError && error.unknownOutcome
        ? 'PAYMENT_OUTCOME_UNKNOWN'
        : error instanceof ApiException ? error.code : 'PAYMENT_OUTCOME_UNKNOWN';
      await this.markReview(orderId, payment.id, detail, correlationId);
      if (error instanceof ApiException) throw error;
      throw new ApiException(
        HttpStatus.BAD_GATEWAY,
        'PAYMENT_RECONCILIATION_REQUIRED',
        'Pix creation outcome is unknown; do not retry checkout. Reconciliation is required.',
        { cause: error },
      );
    }
  }

  private validateCreateResponse(
    remote: Awaited<ReturnType<MercadoPagoClient['createPixOrder']>>,
    order: Awaited<ReturnType<CheckoutService['loadOwnOrder']>>,
    settings: MercadoPagoSettings,
  ) {
    const fail = (code: string, detail: string): never => {
      throw new ApiException(HttpStatus.BAD_GATEWAY, code, detail);
    };
    if (remote.external_reference !== order.payment!.externalReference || String(remote.user_id ?? '') !== settings.sellerId) {
      fail('PAYMENT_PROVIDER_IDENTITY_MISMATCH', 'Provider order reference or seller does not match');
    }
    if (remote.live_mode !== undefined && remote.live_mode !== settings.liveMode) {
      fail('PAYMENT_MODE_MISMATCH', 'Provider order mode does not match the configured credential');
    }
    if (decimalToCents(remote.total_amount) !== order.totalAmount || remote.transactions.payments.length !== 1) {
      fail('PAYMENT_AMOUNT_MISMATCH', 'Provider order amount does not match the reservation');
    }
    const pix = remote.transactions.payments[0]!;
    if (pix.payment_method.id !== 'pix' || pix.payment_method.type !== 'bank_transfer'
      || decimalToCents(pix.amount) !== order.totalAmount) {
      fail('PAYMENT_PROVIDER_MISMATCH', 'Provider response does not contain the expected Pix payment');
    }
    const currency = remote.currency ?? remote.currency_code ?? pix.currency ?? pix.currency_code;
    if (currency && currency !== 'BRL') {
      fail('PAYMENT_CURRENCY_MISMATCH', 'Provider currency is not BRL');
    }
    if (!pix.payment_method.qr_code) {
      fail('PIX_QR_CODE_MISSING', 'Provider response did not include the Pix copy-and-paste QR code');
    }
    return pix;
  }

  private async presentStoredPix(order: Awaited<ReturnType<CheckoutService['loadOwnOrder']>>): Promise<Record<string, unknown>> {
    const payment = order.payment!;
    const qr = storedPixSchema.parse(JSON.parse(this.crypto.decrypt(payment.pixQrCodeEncrypted!)));
    const ticketUrl = payment.pixTicketUrlEncrypted ? this.crypto.decrypt(payment.pixTicketUrlEncrypted) : null;
    return {
      order: presentOrder(order),
      payment: {
        id: payment.id, status: payment.status, mode: payment.providerMode,
        qrCode: qr.qrCode ?? null, qrCodeBase64: qr.qrCodeBase64 ?? null, ticketUrl,
        expiresAt: payment.expiresAt, confirmation: 'SERVER_RECONCILIATION_REQUIRED',
      },
    };
  }

  private async reserve(
    tx: Prisma.TransactionClient,
    principal: Principal,
    input: CreateOrderInput,
    minutes: number,
  ): Promise<Reservation> {
    const maxQuantity = buyerEventMaxQuantity();
    const activeOrders = await tx.order.findMany({
      where: {
        eventId: input.eventId,
        buyerUserId: principal.id,
        status: { in: ['PENDING_PAYMENT', 'PAID'] },
        inventoryStatus: { in: ['RESERVED', 'CONFIRMED'] },
      },
      select: { items: { select: { quantity: true } } },
    });
    const usedQuantity = activeOrders.reduce(
      (sum, order) => sum + order.items.reduce((s, item) => s + item.quantity, 0), 0,
    );
    const requestedQuantity = input.items.reduce((sum, item) => sum + item.quantity, 0);
    if (usedQuantity + requestedQuantity > maxQuantity) {
      throw new ApiException(
        HttpStatus.CONFLICT, 'BUYER_LIMIT_EXCEEDED',
        `The per-event buyer quantity limit is ${maxQuantity}`,
      );
    }
    const preliminary = await tx.event.findFirst({ where: { id: input.eventId, status: 'PUBLISHED' }, select: {
      id: true, organizerId: true, isFictitious: true,
    } });
    if (!preliminary) {
      throw new ApiException(HttpStatus.CONFLICT, 'EVENT_NOT_ON_SALE', 'This event is not currently on sale');
    }
    let settings: MercadoPagoSettings | null = null;
    if (!preliminary.isFictitious) {
      settings = mercadoPagoSettings();
      if (!settings.platformOrganizerId || settings.platformOrganizerId !== preliminary.organizerId) {
        throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'THIRD_PARTY_SALES_LOCKED', 'Only the configured Masterplay own event can use this pilot');
      }
    }

    let rows: Array<{
      order_id: string; event_id: string; organizer_id: string;
      total_amount: bigint | number | string; expires_at: Date | string;
      is_fictitious: boolean; event_title: string;
    }>;
    try {
      rows = await tx.$queryRaw`SELECT
        out_order_id AS order_id, out_event_id AS event_id, out_organizer_id AS organizer_id,
        out_total_amount AS total_amount, out_expires_at AS expires_at,
        out_is_fictitious AS is_fictitious, out_event_title AS event_title
      FROM "jp2_commerce"."jp2_reserve_order"(
        ${input.eventId}::uuid, ${JSON.stringify(input.items)}::jsonb, ${minutes},
        ${settings?.platformOrganizerId ?? null}::uuid, ${settings !== null},
        ${input.couponCode ?? null}::text
      )`;
    } catch (error) {
      mapReserveError(error);
    }
    const row = rows[0];
    if (!row) throw new Error('Reservation function returned no order');
    const buyer = await tx.user.findUniqueOrThrow({ where: { id: principal.id }, select: { email: true, fullName: true } });
    const expiresAt = row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at);
    return {
      order: {
        id: row.order_id, eventId: row.event_id, organizerId: row.organizer_id,
        totalAmount: BigInt(row.total_amount), expiresAt, isFictitious: row.is_fictitious,
      },
      buyer,
      event: { title: row.event_title, isFictitious: row.is_fictitious },
      settings: row.is_fictitious ? null : settings,
    };
  }

  private async loadOwnOrder(principal: Principal, orderId: string) {
    const order = await this.database.withPrincipal(principal, (tx) => tx.order.findFirst({ where: {
      id: orderId, buyerUserId: principal.id,
    }, include: {
      items: true,
      event: { select: { title: true, slug: true, startsAt: true, timezone: true } },
      buyer: { select: { email: true, fullName: true } },
      payment: true,
    } }));
    if (!order) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Order not found or outside the authorized scope');
    return order;
  }

  private async releaseAfterDefiniteFailure(
    orderId: string,
    paymentId: string,
    providerCode: string,
    correlationId: string,
  ): Promise<void> {
    await this.database.withSystem(async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true, payment: true } });
      if (order.status !== 'PENDING_PAYMENT' || order.inventoryStatus !== 'RESERVED'
        || !order.payment || order.payment.id !== paymentId || !['CREATED', 'CREATING'].includes(order.payment.status)) {
        throw new ApiException(HttpStatus.CONFLICT, 'PAYMENT_REVIEW_REQUIRED', 'Payment state changed; automatic release was blocked');
      }
      for (const item of order.items) {
        const changed = await tx.$executeRaw`UPDATE ticket_inventories SET reserved_quantity = reserved_quantity - ${item.quantity}, version = version + 1, updated_at = now()
          WHERE ticket_batch_id = ${item.ticketBatchId}::uuid AND organizer_id = ${item.organizerId}::uuid
          AND event_id = ${item.eventId}::uuid AND sector_id = ${item.sectorId}::uuid AND reserved_quantity >= ${item.quantity}`;
        if (changed !== 1) throw new ApiException(HttpStatus.CONFLICT, 'PAYMENT_REVIEW_REQUIRED', 'Inventory changed; automatic release was blocked');
      }
      const sectors = new Map<string, number>();
      for (const item of order.items) sectors.set(item.sectorId, (sectors.get(item.sectorId) ?? 0) + item.quantity);
      for (const [sectorId, quantity] of sectors) {
        const changed = await tx.$executeRaw`UPDATE sector_inventories SET reserved_quantity = reserved_quantity - ${quantity}, updated_at = now()
          WHERE sector_id = ${sectorId}::uuid AND organizer_id = ${order.organizerId}::uuid AND event_id = ${order.eventId}::uuid
          AND reserved_quantity >= ${quantity}`;
        if (changed !== 1) throw new ApiException(HttpStatus.CONFLICT, 'PAYMENT_REVIEW_REQUIRED', 'Sector inventory changed; automatic release was blocked');
      }
      await tx.payment.update({ where: { id: paymentId }, data: {
        status: 'FAILED', statusDetail: providerCode.slice(0, 120), version: { increment: 1 },
      } });
      await tx.order.update({ where: { id: orderId }, data: {
        status: 'CANCELLED', inventoryStatus: 'RELEASED', version: { increment: 1 },
      } });
      await tx.paymentEvent.create({ data: {
        paymentId, orderId, organizerId: order.organizerId, source: 'CHECKOUT', outcome: 'FAILED',
        amount: order.totalAmount, currencyCode: order.currencyCode,
        detailCode: 'PROVIDER_DEFINITE_FAILURE_RESERVATION_RELEASED', correlationId,
      } });
    });
  }

  private async markReview(orderId: string, paymentId: string, detailCode: string, correlationId: string): Promise<void> {
    await this.database.withSystem(async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
      const payment = await tx.payment.findUnique({ where: { id: paymentId } });
      if (!payment || payment.orderId !== orderId) return;
      await tx.payment.update({ where: { id: payment.id }, data: {
        status: 'NEEDS_REVIEW', statusDetail: detailCode.slice(0, 120), version: { increment: 1 },
      } });
      await tx.order.update({ where: { id: orderId }, data: { status: 'PAYMENT_REVIEW', version: { increment: 1 } } });
      await tx.paymentEvent.create({ data: {
        paymentId, orderId, organizerId: payment.organizerId, source: 'CHECKOUT', outcome: 'NEEDS_REVIEW',
        amount: payment.amount, currencyCode: payment.currencyCode,
        detailCode: detailCode.slice(0, 120), correlationId,
      } });
    });
  }
}

function mapReserveError(error: unknown): never {
  if (error instanceof ApiException) throw error;
  const message = error instanceof Error ? error.message : '';
  const codes = [
    'INVALID_ORDER_INPUT', 'BUYER_PROFILE_REQUIRED', 'EVENT_NOT_ON_SALE',
    'REAL_SALES_LOCKED', 'THIRD_PARTY_SALES_LOCKED', 'TICKET_BATCH_UNAVAILABLE',
    'CURRENCY_NOT_SUPPORTED', 'TICKET_QUANTITY_INVALID', 'INSUFFICIENT_STOCK',
    'INSUFFICIENT_SECTOR_CAPACITY', 'INVALID_ORDER_AMOUNT', 'COUPON_INVALID',
    'COUPON_EXHAUSTED',
  ];
  const code = codes.find((candidate) => message.includes(candidate));
  if (code) {
    const status = code === 'BUYER_PROFILE_REQUIRED' ? HttpStatus.FORBIDDEN
      : ['REAL_SALES_LOCKED', 'THIRD_PARTY_SALES_LOCKED'].includes(code)
        ? HttpStatus.SERVICE_UNAVAILABLE
        : code.startsWith('COUPON_') ? HttpStatus.UNPROCESSABLE_ENTITY : HttpStatus.CONFLICT;
    throw new ApiException(status, code, 'The order could not be reserved with the requested tickets');
  }
  throw error;
}
