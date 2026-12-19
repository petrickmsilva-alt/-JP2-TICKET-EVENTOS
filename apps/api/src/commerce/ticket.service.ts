import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@jp2/database';
import { toDataURL } from 'qrcode';
import { ApiException } from '../common/api-exception';
import { iso } from '../common/domain';
import { DatabaseService } from '../database/database.service';
import { AuthorizationService } from '../identity/authorization.service';
import type { Principal } from '../identity/principal';
import { CommerceCryptoService } from './crypto.service';

const ticketInclude = {
  order: { select: { status: true, isFictitious: true, payment: { select: { status: true } } } },
  event: { select: { title: true, slug: true, startsAt: true, timezone: true, status: true } },
  sector: { select: { name: true } },
  ticketBatch: { select: { name: true } },
  orderItem: { select: { ticketTypeName: true, batchName: true } },
} satisfies Prisma.TicketInclude;

type TicketWithDetails = Prisma.TicketGetPayload<{ include: typeof ticketInclude }>;

@Injectable()
export class TicketService {
  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly crypto: CommerceCryptoService,
  ) {}

  async listOwn(principal: Principal, orderId?: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'tickets.read');
    const tickets = await this.database.withPrincipal(principal, (tx) => tx.ticket.findMany({
      where: { currentHolderUserId: principal.id, ...(orderId ? { orderId } : {}) },
      include: ticketInclude, orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }], take: 200,
    }));
    return { data: tickets.map((ticket) => this.present(ticket)) };
  }

  async credential(principal: Principal, ticketId: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'tickets.read');
    const ticket = await this.database.withPrincipal(principal, (tx) => tx.ticket.findFirst({
      where: { id: ticketId, currentHolderUserId: principal.id }, include: ticketInclude,
    }));
    if (!ticket) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Ticket not found or outside the authorized scope');
    this.assertActiveOrder(ticket);
    const credential = this.crypto.decrypt(ticket.credentialEncrypted);
    if (!/^[A-Za-z0-9_-]{43}$/u.test(credential) || this.crypto.hash(credential) !== ticket.credentialHash) {
      throw new ApiException(HttpStatus.CONFLICT, 'TICKET_CREDENTIAL_INVALID', 'Stored ticket credential is inconsistent');
    }
    const qrCodeDataUrl = await toDataURL(credential, {
      errorCorrectionLevel: 'M', margin: 2, width: 320,
      color: { dark: '#17233c', light: '#ffffff' },
    });
    return {
      ...this.present(ticket), credential, qrPayload: credential, qrCodeDataUrl,
      privacy: 'Random credential only; no buyer personal data is encoded',
    };
  }

  private assertActiveOrder(ticket: TicketWithDetails): void {
    if (ticket.order.status !== 'PAID' || ticket.order.payment?.status !== 'APPROVED') {
      throw new ApiException(HttpStatus.CONFLICT, 'TICKET_PAYMENT_NOT_CONFIRMED', 'Tickets are available only after server-confirmed payment');
    }
    if (ticket.order.isFictitious && process.env.NODE_ENV === 'production') {
      throw new ApiException(HttpStatus.FORBIDDEN, 'FICTITIOUS_TICKET_LOCKED', 'Synthetic tickets cannot be used in production');
    }
  }

  private present(ticket: TicketWithDetails): Record<string, unknown> {
    return {
      id: ticket.id, orderId: ticket.orderId, eventId: ticket.eventId,
      status: ticket.status, ticketSequence: ticket.ticketSequence,
      issuedAt: iso(ticket.issuedAt), usedAt: iso(ticket.usedAt),
      event: {
        title: ticket.event.title, slug: ticket.event.slug,
        startsAt: iso(ticket.event.startsAt), timezone: ticket.event.timezone,
      },
      sector: ticket.sector.name,
      ticketType: ticket.orderItem.ticketTypeName,
      batch: ticket.orderItem.batchName,
    };
  }
}
