import { HttpStatus, Injectable } from '@nestjs/common';
import type { OrderListQuery } from '@jp2/contracts';
import { Prisma } from '@jp2/database';
import { z } from 'zod';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { AuthorizationService } from '../identity/authorization.service';
import type { Principal } from '../identity/principal';
import { CommerceCryptoService } from './crypto.service';
import { presentOrder } from './order.presenter';

const orderInclude = {
  items: true,
  event: { select: { title: true, slug: true, startsAt: true, timezone: true } },
  payment: true,
} satisfies Prisma.OrderInclude;

const storedPixSchema = z.object({
  qrCode: z.string().min(16).max(8_192).optional(),
  qrCodeBase64: z.string().max(2_000_000).optional(),
}).strict();

@Injectable()
export class OrderService {
  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly crypto: CommerceCryptoService,
  ) {}

  async list(principal: Principal, query: OrderListQuery): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'orders.read');
    const records = await this.database.withPrincipal(principal, (tx) => tx.order.findMany({
      where: this.scopeWhere(principal),
      include: orderInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    }));
    const hasMore = records.length > query.limit;
    const page = hasMore ? records.slice(0, query.limit) : records;
    return {
      data: page.map((order) => presentOrder(order)),
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
    };
  }

  async get(principal: Principal, orderId: string): Promise<Record<string, unknown>> {
    return presentOrder(await this.getRecord(principal, orderId));
  }

  async pix(principal: Principal, orderId: string): Promise<Record<string, unknown>> {
    const order = await this.getRecord(principal, orderId);
    this.authorization.assert(principal, 'payments.read');
    if (order.buyerUserId !== principal.id) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'BUYER_OWNERSHIP_REQUIRED', 'Only the buyer can read this Pix credential');
    }
    const payment = order.payment;
    if (!payment?.pixQrCodeEncrypted) {
      throw new ApiException(HttpStatus.NOT_FOUND, 'PIX_CREDENTIAL_NOT_AVAILABLE', 'No Pix QR code is available for this order');
    }
    const qr = storedPixSchema.parse(JSON.parse(this.crypto.decrypt(payment.pixQrCodeEncrypted)));
    return {
      order: presentOrder(order),
      payment: {
        id: payment.id, status: payment.status, mode: payment.providerMode,
        qrCode: qr.qrCode ?? null, qrCodeBase64: qr.qrCodeBase64 ?? null,
        ticketUrl: payment.pixTicketUrlEncrypted ? this.crypto.decrypt(payment.pixTicketUrlEncrypted) : null,
        expiresAt: payment.expiresAt,
        confirmation: 'ORDER_STATUS_REQUIRES_SERVER_RECONCILIATION',
      },
    };
  }

  private async getRecord(principal: Principal, orderId: string) {
    this.authorization.assert(principal, 'orders.read');
    const order = await this.database.withPrincipal(principal, (tx) => tx.order.findFirst({
      where: { id: orderId, ...this.scopeWhere(principal) }, include: orderInclude,
    }));
    if (!order) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Order not found or outside the authorized scope');
    if (order.buyerUserId !== principal.id) this.authorization.assert(principal, 'orders.read', order.organizerId);
    return order;
  }

  private scopeWhere(principal: Principal): Prisma.OrderWhereInput {
    if (principal.isInternal) return {};
    const organizerIds = this.authorization.organizerScope(principal, 'orders.read') ?? [];
    const OR: Prisma.OrderWhereInput[] = [{ buyerUserId: principal.id }];
    if (organizerIds.length > 0) OR.push({ organizerId: { in: organizerIds } });
    return { OR };
  }
}
