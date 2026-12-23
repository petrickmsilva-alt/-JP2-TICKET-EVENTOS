import { HttpStatus, Injectable } from '@nestjs/common';
import {
  marketingCampaignCodeSchema,
  marketingVisitCreateSchema,
  type EventMarketingStats,
  type MarketingCampaignSummary,
  type MarketingVisitCreateInput,
} from '@jp2/contracts';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { AuthorizationService } from '../identity/authorization.service';
import type { Principal } from '../identity/principal';
import { RateLimitService } from '../rate-limit/rate-limit.service';

@Injectable()
export class MarketingService {
  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly rateLimit: RateLimitService,
  ) {}

  /**
   * Public campaign beacon. Records a visit for a published event and carries no
   * PII: no buyer identity, no IPs, no raw URLs. Returns 202 either way so the
   * endpoint cannot be used to enumerate events.
   */
  async recordVisit(input: MarketingVisitCreateInput, ip: string): Promise<Record<string, unknown>> {
    const parsed = marketingVisitCreateSchema.parse(input);
    if (process.env.HOMOLOGACAO_MODE === 'true') {
      // Homologação é somente leitura: nenhuma campanha é persistida na classificação
      // pública de eventos; a visita é aceita anonimamente sem persistir dado.
      return { recorded: false, eventId: null };
    }
    await this.rateLimit.consume(`marketing:visit:${ip}`, 60, 60);

    const event = await this.database.withAnonymous((tx) => tx.event.findFirst({
      where: { slug: parsed.slug, status: 'PUBLISHED' },
      select: { id: true },
    }));
    if (!event) return { recorded: false, eventId: null };
    const campaignCode = parsed.utmCampaign ? marketingCampaignCodeSchema.parse(parsed.utmCampaign) : null;
    await this.database.withAnonymous((tx) => tx.marketingVisit.create({
      data: {
        eventId: event.id,
        slug: parsed.slug,
        originPath: parsed.path ? parsed.path.slice(0, 200) : null,
        referrerHost: parsed.referrerHost ? parsed.referrerHost.slice(0, 200) : null,
        utmSource: parsed.utmSource ?? null,
        utmMedium: parsed.utmMedium ?? null,
        utmCampaign: campaignCode,
        utmTerm: parsed.utmTerm ?? null,
        utmContent: parsed.utmContent ?? null,
      },
    }));
    return { recorded: true, eventId: event.id, campaignCode };
  }

  /** Organizer-scoped campaign summary: views, paid orders, revenue. */
  async campaigns(principal: Principal): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'marketing.campaigns.read');
    const organizerIds = this.authorization.organizerScope(principal, 'marketing.campaigns.read');
    const internal = principal.isInternal;

    return this.database.withSystem(async (tx) => {
      const events = await tx.event.findMany({
        where: internal ? {} : { organizerId: { in: organizerIds ?? [] } },
        select: { id: true },
      });
      const eventIds = events.map((event) => event.id);
      if (eventIds.length === 0) {
        return { campaigns: [] satisfies MarketingCampaignSummary[] };
      }
      const [visits, orders] = await Promise.all([
        tx.marketingVisit.findMany({
          where: { eventId: { in: eventIds } },
          select: { utmCampaign: true },
        }),
        tx.order.findMany({
          where: {
            eventId: { in: eventIds },
            status: 'PAID',
            ...(internal ? {} : { organizerId: { in: organizerIds ?? [] } }),
          },
          select: { campaignCode: true, totalAmount: true },
        }),
      ]);
      const byCampaign = new Map<string, MarketingCampaignSummary>();
      for (const visit of visits) {
        if (!visit.utmCampaign) continue;
        const code = visit.utmCampaign;
        const current = byCampaign.get(code) ?? { campaignCode: code, visits: 0, ordersPaid: 0, revenueCents: 0 };
        current.visits += 1;
        byCampaign.set(code, current);
      }
      for (const order of orders) {
        if (!order.campaignCode) continue;
        const code = order.campaignCode;
        const current = byCampaign.get(code) ?? { campaignCode: code, visits: 0, ordersPaid: 0, revenueCents: 0 };
        current.ordersPaid += 1;
        current.revenueCents += Number(order.totalAmount);
        byCampaign.set(code, current);
      }
      const campaigns = [...byCampaign.values()].sort((left, right) => right.revenueCents - left.revenueCents).slice(0, 25);
      return { campaigns };
    });
  }

  /** Per-event sales/campaign stats for the organizer portal. */
  async eventStats(principal: Principal, eventId: string): Promise<EventMarketingStats> {
    this.authorization.assert(principal, 'reports.operational.read');
    return this.database.withSystem(async (tx) => {
      const event = await tx.event.findUnique({ where: { id: eventId }, select: { id: true, organizerId: true } });
      if (!event) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Event not found or outside the authorized scope');
      if (!principal.isInternal) {
        const inScope = principal.organizerIds.includes(event.organizerId)
          && this.authorization.organizerScope(principal, 'reports.operational.read')?.includes(event.organizerId);
        if (!inScope) throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this event');
      }

      const [visits, orders, tickets, couponOrders] = await Promise.all([
        tx.marketingVisit.findMany({ where: { eventId }, select: { utmCampaign: true } }),
        tx.order.findMany({
          where: { eventId },
          select: { status: true, totalAmount: true, campaignCode: true, couponCode: true },
        }),
        tx.ticket.count({ where: { eventId, status: { in: ['ISSUED', 'USED'] } } }),
        tx.order.count({ where: { eventId, couponCode: { not: null } } }),
      ]);

      const campaignsMap = new Map<string, MarketingCampaignSummary>();
      for (const visit of visits) {
        if (!visit.utmCampaign) continue;
        const current = campaignsMap.get(visit.utmCampaign) ?? { campaignCode: visit.utmCampaign, visits: 0, ordersPaid: 0, revenueCents: 0 };
        current.visits += 1;
        campaignsMap.set(visit.utmCampaign, current);
      }
      for (const order of orders) {
        if (order.status !== 'PAID') continue;
        const current = campaignsMap.get(order.campaignCode ?? '(sem campanha)') ?? { campaignCode: order.campaignCode ?? '(sem campanha)', visits: 0, ordersPaid: 0, revenueCents: 0 };
        current.ordersPaid += 1;
        current.revenueCents += Number(order.totalAmount);
        campaignsMap.set(current.campaignCode, current);
      }

      return {
        eventId: event.id,
        views: visits.length,
        ordersPaid: orders.filter((order) => order.status === 'PAID').length,
        ordersPending: orders.filter((order) => order.status === 'PENDING_PAYMENT').length,
        revenueCents: orders.filter((order) => order.status === 'PAID').reduce((sum, order) => sum + Number(order.totalAmount), 0),
        ticketsIssued: tickets,
        couponsUsed: couponOrders,
        campaigns: [...campaignsMap.values()].sort((left, right) => right.revenueCents - left.revenueCents).slice(0, 25),
      };
    });
  }
}
