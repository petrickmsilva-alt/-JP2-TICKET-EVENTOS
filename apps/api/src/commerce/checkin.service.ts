import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@jp2/database';
import { checkinLogsQuerySchema, type CheckinLogEntry, type CheckinLogsQueryInput, type CheckinOutcome, type CheckinStats } from '@jp2/contracts';
import { ApiException } from '../common/api-exception';
import { iso } from '../common/domain';
import { DatabaseService } from '../database/database.service';
import { AuthorizationService } from '../identity/authorization.service';
import type { Principal } from '../identity/principal';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import { CommerceCryptoService } from './crypto.service';

const checkinInclude = {
  order: { select: { status: true, isFictitious: true, payment: { select: { status: true } } } },
  event: { select: { status: true, title: true } },
  sector: { select: { name: true } },
} satisfies Prisma.TicketInclude;

@Injectable()
export class CheckinService {
  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly rateLimit: RateLimitService,
    private readonly crypto: CommerceCryptoService,
  ) {}

  async validate(
    principal: Principal,
    credential: string,
    correlationId: string,
    ip: string,
  ): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'checkin.validate.human');
    if (!principal.mfaVerifiedAt) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'MFA_REQUIRED', 'A verified MFA session is required for check-in');
    }
    await this.rateLimit.consume(`checkin:principal:${principal.id}`, 60, 60);
    await this.rateLimit.consume(`checkin:ip:${ip}`, 120, 60);
    const credentialHash = this.crypto.hash(credential);
    const found = await this.database.withPrincipal(principal, (tx) => tx.ticket.findFirst({
      where: { credentialHash }, select: { id: true, organizerId: true, eventId: true },
    }));
    if (!found) return { outcome: 'INVALID', detailCode: 'CREDENTIAL_NOT_FOUND' };
    this.authorization.assert(principal, 'checkin.validate.human', found.organizerId);

    return this.database.withPrincipal(principal, async (tx) => {
      await tx.$queryRaw`SELECT id FROM tickets WHERE id = ${found.id}::uuid AND organizer_id = ${found.organizerId}::uuid FOR UPDATE`;
      const ticket = await tx.ticket.findUnique({ where: { id: found.id }, include: checkinInclude });
      if (!ticket) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Ticket not found or outside the authorized scope');
      let outcome: 'SUCCESS' | 'DUPLICATE' | 'BLOCKED' = 'SUCCESS';
      let detailCode: string | null = null;
      let usedAt = ticket.usedAt;
      if (ticket.status === 'USED') {
        outcome = 'DUPLICATE'; detailCode = 'TICKET_ALREADY_USED';
      } else if (ticket.status !== 'ISSUED') {
        outcome = 'BLOCKED'; detailCode = 'TICKET_STATUS_BLOCKED';
      } else if (ticket.order.status !== 'PAID' || ticket.order.payment?.status !== 'APPROVED') {
        outcome = 'BLOCKED'; detailCode = 'PAYMENT_NOT_CONFIRMED';
      } else if (ticket.order.isFictitious && process.env.NODE_ENV === 'production') {
        outcome = 'BLOCKED'; detailCode = 'FICTITIOUS_TICKET_LOCKED';
      } else if (ticket.event.status !== 'PUBLISHED') {
        outcome = 'BLOCKED'; detailCode = 'EVENT_NOT_ACTIVE';
      } else {
        usedAt = new Date();
        const updated = await tx.ticket.updateMany({ where: { id: ticket.id, status: 'ISSUED' }, data: {
          status: 'USED', usedAt, version: { increment: 1 },
        } });
        if (updated.count !== 1) {
          outcome = 'DUPLICATE'; detailCode = 'TICKET_ALREADY_USED'; usedAt = ticket.usedAt;
        }
      }
      await tx.checkin.create({ data: {
        ticketId: ticket.id, organizerId: ticket.organizerId, eventId: ticket.eventId,
        actorUserId: principal.id, outcome, detailCode, correlationId,
      } });
      return {
        outcome, detailCode, ticketId: ticket.id, eventId: ticket.eventId,
        eventTitle: ticket.event.title, sector: ticket.sector.name,
        usedAt: iso(usedAt), correlationId,
      };
    });
  }

  /** Recent, tenant-scoped check-in entries (registro de entrada). Append-only mirror of validated tickets. */
  async listLogs(principal: Principal, query: CheckinLogsQueryInput): Promise<{ data: CheckinLogEntry[] }> {
    const parsed = checkinLogsQuerySchema.parse(query);
    this.authorization.assert(principal, 'checkin.logs.read');
    const organizerIds = this.authorization.organizerScope(principal, 'checkin.logs.read');
    const internal = principal.isInternal;
    if (!internal && (organizerIds === null || organizerIds.length === 0)) {
      return { data: [] };
    }
    const rows = await this.database.withSystem((tx) => tx.checkin.findMany({
      where: {
        ...(parsed.eventId ? { eventId: parsed.eventId } : {}),
        ...(internal ? {} : { organizerId: { in: organizerIds! } }),
      },
      select: { id: true, ticketId: true, eventId: true, outcome: true, detailCode: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: parsed.limit,
    }));
    return {
      data: rows.map((row) => ({
        id: row.id,
        ticketId: row.ticketId,
        eventId: row.eventId,
        outcome: row.outcome as CheckinOutcome,
        detailCode: row.detailCode,
        createdAt: iso(row.createdAt) ?? row.createdAt.toISOString(),
      })),
    };
  }

  /** Per-event entry summary (counts by outcome), tenant-scoped. */
  async stats(principal: Principal, eventId: string): Promise<CheckinStats> {
    this.authorization.assert(principal, 'checkin.logs.read');
    const organizerIds = this.authorization.organizerScope(principal, 'checkin.logs.read');
    const internal = principal.isInternal;
    const event = await this.database.withSystem((tx) => tx.event.findUnique({ where: { id: eventId }, select: { id: true, title: true, organizerId: true } }));
    if (!event) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Event not found or outside the authorized scope');
    if (!internal) {
      const scope = organizerIds ?? [];
      if (scope.length === 0 || !scope.includes(event.organizerId)) {
        throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this event');
      }
    }
    const rows = await this.database.withSystem((tx) => tx.checkin.findMany({
      where: { eventId },
      select: { outcome: true, ticketId: true, createdAt: true },
    }));
    const count = (outcome: CheckinOutcome) => rows.filter((row) => row.outcome === outcome).length;
    const success = count('SUCCESS');
    const lastSuccessAt = rows.filter((row) => row.outcome === 'SUCCESS').map((row) => row.createdAt).sort((a: Date, b: Date) => b.getTime() - a.getTime())[0];
    return {
      eventId: event.id,
      eventTitle: event.title,
      total: rows.length,
      success,
      duplicate: count('DUPLICATE'),
      blocked: count('BLOCKED'),
      invalid: count('INVALID'),
      distinctTickets: new Set(rows.filter((row) => row.outcome === 'SUCCESS' && row.ticketId).map((row) => row.ticketId)).size,
      lastSuccessAt: lastSuccessAt ? iso(lastSuccessAt as Date) : null,
    };
  }
}