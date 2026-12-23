import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@jp2/database';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { AuthorizationService } from '../identity/authorization.service';
import type { Principal } from '../identity/principal';
import {
  checkEmailProviderConnectivity, emailProviderFactory, emailProviderStatus,
  parseEmailWebhookPayload as emailWebhookPayload, verifyEmailWebhookSignature,
  isTransientEmailError, retryDelayMs, EMAIL_SEND_MAX_ATTEMPTS,
  type EmailConnectivityResult,
  type EmailProviderPresentation,
  type EmailSenderPort,
  type EmailSenderResult,
} from './crm.email-provider';
import {
  CRM_AUTOMATION_TRIGGERS,
  crmSegmentCreateSchema, crmSegmentUpdateSchema,
  crmAutomationRuleCreateSchema, crmAutomationRuleUpdateSchema,
  crmCampaignCreateSchema, crmCampaignUpdateSchema, crmCampaignScheduleSchema,
  crmTemplateCreateSchema, crmTemplateUpdateSchema,
  crmSuppressSchema, crmRecoverSchema,
  crmEmailWebhookEventSchema,
} from '@jp2/contracts';
import {
  BuyerStats, correlationId, csvEscape, filterSegmentMembers, iso, isCrmSegmentTriggerValid,
  isCrmCampaignKind, type SegmentFiltersLike,
} from './crm.shared';

function badRequest(code: string, detail: string): never {
  throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, code, detail);
}

function notFound(code: string, detail: string): never {
  throw new ApiException(HttpStatus.NOT_FOUND, code, detail);
}

function forbidden(code: string, detail: string): never {
  throw new ApiException(HttpStatus.FORBIDDEN, code, detail);
}

@Injectable()
export class CrmService {
  private readonly logger = new Logger('CrmService');
  private readonly emailProvider: EmailSenderPort;

  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {
    this.emailProvider = emailProviderFactory();
  }

  /* ---------- scope helpers ---------- */

  private organizerIdsOf(principal: Principal): string[] {
    return principal.organizerIds;
  }

  private assertOwned(principal: Principal, organizerId: string | null): void {
    if (this.authorization.organizerScope(principal, 'crm.buyers.read') === null && principal.isInternal) return;
    if (!organizerId) {
      if (principal.isInternal) return;
      forbidden('ORGANIZER_SCOPE_DENIED', 'An organizer scope is required for this operation');
    }
    if (principal.isInternal) return;
    if (!principal.organizerIds.includes(organizerId)) {
      forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied for this organizer');
    }
  }

  private async ownOrganizerInScope(principal: Principal, organizerId: string | null): Promise<boolean> {
    if (principal.isInternal) return true;
    if (!organizerId) return false;
    return principal.organizerIds.includes(organizerId);
  }

  /* ---------- buyers / profile ---------- */

  async profileOwn(principal: Principal): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.buyers.read');
    return this.buildProfile(principal, principal, principal.id, true);
  }

  async profile(principal: Principal, userId: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.buyers.read');
    // Self (buyer), internal (any), organizer (only buyers of own events).
    if (principal.id !== userId && !principal.isInternal) {
      if (principal.organizerIds.length === 0) forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied');
      // membership check happens inside buildProfile via scope
    }
    return this.buildProfile(principal, principal, userId, false);
  }

  private async buildProfile(
    principal: Principal,
    transactionPrincipal: Principal,
    userId: string,
    isSelf: boolean,
  ): Promise<Record<string, unknown>> {
    return this.database.withPrincipal(transactionPrincipal, async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, fullName: true, email: true, status: true, createdAt: true, updatedAt: true },
      });
      if (!user) notFound('NOT_FOUND', 'Buyer not found');

      const orders = await tx.order.findMany({
        where: { buyerUserId: userId },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true, orderNumber: true, status: true, totalAmount: true, currencyCode: true,
          campaignCode: true, paidAt: true, createdAt: true, updatedAt: true, eventId: true, organizerId: true,
          event: { select: { title: true, slug: true, startsAt: true, category: { select: { code: true, name: true } }, venue: { select: { city: true, state: true } } } },
        },
      });
      // Organizer scope: drop orders outside the principal's own scope.
      // For self reads, principal.isInternal/selfBypass — we enforce scope only when organizer-ish.
      let visibleOrders = orders;
      if (principal.organizerIds.length && !principal.isInternal) {
        visibleOrders = orders.filter((order) => principal.organizerIds.includes(order.organizerId));
        if (!isSelf && visibleOrders.length === 0 && principal.id !== userId) {
          // Not a buyer of own events → do not leak the buyer's existence.
          notFound('NOT_FOUND', 'Buyer not found');
        }
      }
      // For scoped organizer reads of a non-self buyer, we intentionally omit
      // identity data in the response (name/email) to avoid leaking unrelated
      // buyers. Self reads keep everything.
      const showIdentity = isSelf || principal.isInternal;

      const paidOrders = visibleOrders.filter((order) => order.status === 'PAID');
      const totalSpentCents = paidOrders.reduce((sum, order) => sum + Number(order.totalAmount), 0);
      const repurchase = paidOrders.length >= 2;

      const tickets = await tx.ticket.findMany({
        where: { currentHolderUserId: userId },
        select: { id: true, status: true, orderId: true, eventId: true, issuedAt: true, usedAt: true, cancelledAt: true, event: { select: { title: true, startsAt: true } } },
        orderBy: { issuedAt: 'desc' },
        take: 20,
      });

      const favorites = await tx.marketplaceFavorite.findMany({
        where: { userId },
        select: { eventId: true, createdAt: true, event: { select: { title: true, slug: true, startsAt: true, category: { select: { code: true, name: true } } } } },
        orderBy: { createdAt: 'desc' },
        take: 20,
      });

      // Events "consulted" (favorites + ordered events) — anonymous visits are never reconstructed.
      const consultedMap = new Map<string, { eventId: string; title: string; slug: string; startsAt: string; category: { code: string; name: string } | null }>();
      for (const fav of favorites) {
        const event = fav.event as { title: string; slug: string; startsAt: Date; category: { code: string; name: string } | null } | null;
        if (!event) continue;
        consultedMap.set(fav.eventId, { eventId: fav.eventId, title: event.title, slug: event.slug, startsAt: iso(event.startsAt) ?? '', category: event.category });
      }
      for (const order of visibleOrders) {
        const event = order.event;
        if (!consultedMap.has(order.eventId)) {
          consultedMap.set(order.eventId, { eventId: order.eventId, title: event?.title ?? '', slug: event?.slug ?? '', startsAt: iso(event?.startsAt) ?? '', category: event?.category ?? null });
        }
      }

      const deliveries = await tx.crmCampaignDelivery.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { id: true, campaignId: true, status: true, sentAt: true, createdAt: true },
      });

      const newsletter = await tx.newsletterPreference.findFirst({
        where: { userId },
        select: { consent: true, consentVersion: true, updatedAt: true, email: true },
      });

      const suppression = await tx.crmSuppression.findFirst({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        select: { reason: true, source: true, createdAt: true },
      });

      const originCampaigns = new Map<string, { campaignCode: string; orders: number; revenueCents: number }>();
      for (const order of paidOrders) {
        if (!order.campaignCode) continue;
        const current = originCampaigns.get(order.campaignCode) ?? { campaignCode: order.campaignCode, orders: 0, revenueCents: 0 };
        current.orders += 1;
        current.revenueCents += Number(order.totalAmount);
        originCampaigns.set(order.campaignCode, current);
      }

      const categoryPrefs = new Map<string, { code: string; name: string; score: number }>();
      for (const order of visibleOrders) {
        if (!order.event?.category) continue;
        const code = order.event.category.code;
        const current = categoryPrefs.get(code) ?? { code, name: order.event.category.name, score: 0 };
        current.score += order.status === 'PAID' ? 2 : 1;
        categoryPrefs.set(code, current);
      }
      for (const favorite of favorites) {
        const category = favorite.event?.category as { code: string; name: string } | null;
        if (!category) continue;
        const current = categoryPrefs.get(category.code) ?? { code: category.code, name: category.name, score: 0 };
        current.score += 1;
        categoryPrefs.set(category.code, current);
      }
      const categoryPreferences = [...categoryPrefs.values()].sort((left, right) => right.score - left.score).slice(0, 8);

      const unsubscribed = suppression !== null
        || (newsletter !== null && newsletter.consent === false)
        || (isSelf && newsletter === null); // self buyer never consented yet

      const recentOrders = visibleOrders.slice(0, 10).map((order) => ({
        id: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        totalAmountCents: Number(order.totalAmount),
        currencyCode: order.currencyCode,
        paidAt: iso(order.paidAt),
        campaignCode: order.campaignCode,
        eventId: order.eventId,
        eventTitle: order.event?.title ?? null,
      }));

      const communication = deliveries.map((delivery) => ({
        id: delivery.id,
        campaignId: delivery.campaignId,
        status: delivery.status,
        sentAt: iso(delivery.sentAt) ?? iso(delivery.createdAt),
      }));

      const profile: Record<string, unknown> = {
        basis: 'observed',
        id: user.id,
        fullName: showIdentity || isSelf ? user.fullName : null,
        email: showIdentity ? user.email : null,
        status: user.status,
        isRegisteredBuyer: paidOrders.length > 0,
        createdAt: iso(user.createdAt),
        orders: {
          total: visibleOrders.length,
          paid: paidOrders.length,
          totalSpentCents,
          lastOrderAt: iso(visibleOrders[0]?.createdAt) ?? null,
          repurchase,
          recent: recentOrders,
        },
        tickets: {
          issued: tickets.filter((ticket) => ticket.status === 'ISSUED' || ticket.status === 'USED').length,
          used: tickets.filter((ticket) => ticket.status === 'USED').length,
          cancelled: tickets.filter((ticket) => ticket.status === 'CANCELLED').length,
          events: [...new Map(tickets.filter((ticket: any) => Boolean(ticket.event)).map((ticket: any) => [ticket.eventId, ticket.event] as const)).values()]
            .map((event: any) => ({ title: event.title, startsAt: iso(event.startsAt) })),
        },
        favorites: favorites.map((favorite) => {
          const event = favorite.event as { title: string; slug: string; startsAt: Date } | null;
          return {
            eventId: favorite.eventId,
            title: event?.title ?? null,
            slug: event?.slug ?? null,
            startsAt: iso(event?.startsAt) ?? null,
            createdAt: iso(favorite.createdAt),
          };
        }),
        consultedEvents: [...consultedMap.values()],
        originCampaigns: [...originCampaigns.values()].sort((left, right) => right.revenueCents - left.revenueCents).slice(0, 10),
        categoryPreferences,
        communication,
        consents: {
          newsletter: newsletter
            ? { consent: newsletter.consent, version: newsletter.consentVersion, updatedAt: iso(newsletter.updatedAt), email: newsletter.email }
            : null,
          suppression: suppression
            ? { reason: suppression.reason, source: suppression.source, createdAt: iso(suppression.createdAt) }
            : null,
        },
        unsubscribed,
      };
      return profile;
    });
  }

  async listBuyers(
    principal: Principal,
    query: { cursor?: string; limit: number },
  ): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.buyers.read');
    if (!principal.isInternal && principal.organizerIds.length === 0) {
      forbidden('INTERNAL_ACCESS_REQUIRED', 'A buyer base is limited to internal or scoped organizer access');
    }
    return this.database.withPrincipal(principal, async (tx) => {
      // Materialize scoped buyers with identity hints (buyers are identified users only).
      const eventsWhere = principal.isInternal ? {} : { organizerId: { in: principal.organizerIds } };
      const orders = await tx.order.findMany({
        where: { status: { in: ['PAID', 'PENDING_PAYMENT'] }, ...eventsWhere },
        select: { buyerUserId: true, totalAmount: true, status: true, campaignCode: true, paidAt: true, createdAt: true, organizerId: true },
        orderBy: { createdAt: 'desc' },
        take: 500,
      });
      const byBuyer = new Map<string, { userId: string; paidOrders: number; pendingOrders: number; spentCents: number; lastOrderAt: Date | null; campaignCodes: Set<string>; organizerIds: Set<string> }>();
      for (const order of orders) {
        const current = byBuyer.get(order.buyerUserId) ?? {
          userId: order.buyerUserId, paidOrders: 0, pendingOrders: 0, spentCents: 0, lastOrderAt: null,
          campaignCodes: new Set<string>(), organizerIds: new Set<string>(),
        };
        if (order.status === 'PAID') { current.paidOrders += 1; current.spentCents += Number(order.totalAmount); } else { current.pendingOrders += 1; }
        current.lastOrderAt = current.lastOrderAt && current.lastOrderAt > order.createdAt ? current.lastOrderAt : order.createdAt;
        if (order.campaignCode) current.campaignCodes.add(order.campaignCode);
        current.organizerIds.add(order.organizerId);
        byBuyer.set(order.buyerUserId, current);
      }
      const users = await tx.user.findMany({
        where: { id: { in: [...byBuyer.keys()] } },
        select: { id: true, fullName: true, email: true, status: true, createdAt: true },
      });
      const userMap = new Map(users.map((user) => [user.id, user]));
      const items = [...byBuyer.values()]
        .map((buyer) => {
          const user = userMap.get(buyer.userId);
          return {
            userId: buyer.userId,
            fullName: user?.fullName ?? null,
            email: user?.email ?? null,
            status: user?.status ?? null,
            paidOrders: buyer.paidOrders,
            pendingOrders: buyer.pendingOrders,
            spentCents: buyer.spentCents,
            lastOrderAt: iso(buyer.lastOrderAt),
            organizerIds: [...buyer.organizerIds],
            campaigns: [...buyer.campaignCodes],
          };
        })
        .sort((left, right) => (right.lastOrderAt ?? '') > (left.lastOrderAt ?? '') ? 1 : -1);
      const start = query.cursor ? items.findIndex((item) => item.userId === query.cursor) : -1;
      const paged = start >= 0 ? items.slice(start + 1) : items;
      const page = paged.slice(0, query.limit);
      return { items: page, total: items.length, nextCursor: page.length >= query.limit ? page[page.length - 1]?.userId ?? null : null };
    });
  }

  /* ---------- segments ---------- */

  private async collectBuyerStats(tx: any, organizerId: string | null): Promise<BuyerStats[]> {
    const where = organizerId === null ? {} : { organizerId };
    const orders = await tx.order.findMany({
      where: { status: 'PAID', ...where },
      include: { event: { include: { category: true, venue: true } } },
    });
    const favoriteEvents = await tx.marketplaceFavorite.findMany({
      where: organizerId === null ? {} : { event: { organizerId } },
      include: { event: { include: { category: true } } },
    });
    const userIds = [...new Set([...orders.map((order: any) => order.buyerUserId), ...favoriteEvents.map((favorite: any) => favorite.userId)])];
    const users = userIds.length
      ? await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true, email: true } })
      : [];
    const userMap = new Map<string, { id: string; fullName: string; email: string }>(users.map((user: any) => [user.id, user]));

    const buyerMap = new Map<string, BuyerStats>();
    const ensure = (userId: string): BuyerStats => {
      const existing = buyerMap.get(userId);
      if (existing) return existing;
      const user = userMap.get(userId);
      const next: BuyerStats = {
        userId,
        fullName: user?.fullName ?? null,
        email: user?.email ?? null,
        paidOrders: 0,
        spentCents: 0,
        lastPaidAt: null,
        categoryCodes: [],
        favoriteCategoryCodes: [],
        cities: [],
        pastEventStarts: [],
        campaignCodes: [],
        hasFavorite: false,
      };
      buyerMap.set(userId, next);
      return next;
    };

    for (const order of orders) {
      const stats = ensure(order.buyerUserId);
      stats.paidOrders += 1;
      stats.spentCents += Number(order.totalAmount);
      stats.categoryCodes = [...new Set<string>([...stats.categoryCodes, order.event?.category?.code ?? ''])].filter(Boolean);
      stats.cities = [...new Set<string>([...stats.cities, order.event?.venue?.city ?? ''])].filter(Boolean);
      stats.pastEventStarts.push(order.event?.startsAt ?? order.paidAt ?? new Date());
      if (order.paidAt && (!stats.lastPaidAt || order.paidAt > stats.lastPaidAt)) stats.lastPaidAt = order.paidAt;
      if (order.campaignCode) stats.campaignCodes = [...new Set<string>([...stats.campaignCodes, order.campaignCode])];
    }
    for (const favorite of favoriteEvents) {
      const stats = ensure(favorite.userId);
      stats.hasFavorite = true;
      const code = favorite.event?.category?.code;
      if (code && !stats.favoriteCategoryCodes.includes(code.toUpperCase()) && !stats.favoriteCategoryCodes.includes(code)) {
        stats.favoriteCategoryCodes.push(code.toUpperCase());
      }
    }
    return [...buyerMap.values()];
  }

  private async segmentMembers(tx: any, segment: { kind: string; filters: unknown; organizerId: string | null }, limit: number): Promise<BuyerStats[]> {
    const stats = await this.collectBuyerStats(tx, segment.organizerId);
    return filterSegmentMembers(stats, segment.kind, (segment.filters as SegmentFiltersLike) ?? {}, new Date()).slice(0, limit);
  }

  async listSegments(principal: Principal): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.segments.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const where = principal.isInternal ? {} : { ownerUserId: principal.id };
      const segments = await tx.crmSegment.findMany({
        where, orderBy: { updatedAt: 'desc' }, take: 100,
        select: { id: true, name: true, kind: true, filters: true, status: true, memberCount: true, organizerId: true, version: true, createdAt: true, updatedAt: true },
      });
      return { items: segments.map((segment) => ({ ...segment, memberCount: segment.memberCount })), total: segments.length };
    });
  }

  async createSegment(principal: Principal, input: unknown): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.segments.manage');
    const parsed = crmSegmentCreateSchema.parse(input);
    if (!principal.isInternal) {
      // Organizer: may only create segments scoped to their own events (or unscoped for self).
      const organizerId = parsed.organizerId ?? null;
      if (organizerId !== null && !principal.organizerIds.includes(organizerId)) {
        forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied for this organizer');
      }
      if (parsed.organizerId === null) {
        // Unscoped segment owned by the organizer principal — allowed.
      }
    }
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const created = await tx.crmSegment.create({
        data: {
          name: parsed.name,
          kind: parsed.kind,
          filters: parsed.filters as Prisma.InputJsonValue,
          organizerId: parsed.organizerId ?? null,
          ownerUserId: principal.id,
          status: 'ACTIVE',
        },
      });
      // Count immediately so the stored number is honest.
      const members = await this.segmentMembers(tx, created, 10_000);
      const updated = await tx.crmSegment.update({
        where: { id: created.id },
        data: { memberCount: members.length },
      });
      await this.audit.record(tx, principal, {
        action: 'crm.segment.created', entityType: 'crm_segment', entityId: created.id,
        organizerId: parsed.organizerId ?? null, correlationId: correlation,
        after: { name: parsed.name, kind: parsed.kind, members: members.length },
      });
      return { ...this.presentSegment(updated), memberCount: members.length };
    });
  }

  private presentSegment(segment: any): Record<string, unknown> {
    return {
      id: segment.id,
      name: segment.name,
      kind: segment.kind,
      filters: typeof segment.filters === 'object' && segment.filters !== null ? segment.filters : {},
      status: segment.status,
      memberCount: segment.memberCount,
      organizerId: segment.organizerId,
      version: segment.version,
      createdAt: iso(segment.createdAt),
      updatedAt: iso(segment.updatedAt),
    };
  }

  async getSegment(principal: Principal, id: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.segments.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const segment = await tx.crmSegment.findUnique({ where: { id } });
      if (!segment) notFound('NOT_FOUND', 'Segment not found');
      if (!principal.isInternal && segment.ownerUserId !== principal.id && !principal.organizerIds.includes(segment.organizerId ?? '')) {
        notFound('NOT_FOUND', 'Segment not found');
      }
      const members = await this.segmentMembers(tx, segment, 200);
      return { ...this.presentSegment(segment), members: members.map((member) => ({ userId: member.userId, fullName: member.fullName, email: principal.isInternal || segment.ownerUserId === principal.id ? member.email : null, paidOrders: member.paidOrders, spentCents: member.spentCents, lastPaidAt: iso(member.lastPaidAt) })) };
    });
  }

  async updateSegment(principal: Principal, id: string, input: unknown): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.segments.manage');
    const parsed = crmSegmentUpdateSchema.parse(input);
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const existing = await tx.crmSegment.findUnique({ where: { id } });
      if (!existing) notFound('NOT_FOUND', 'Segment not found');
      if (!principal.isInternal && existing.ownerUserId !== principal.id) forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied for this segment');
      if (parsed.organizerId && !principal.isInternal && !principal.organizerIds.includes(parsed.organizerId)) {
        forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied for this organizer');
      }
      const before = { name: existing.name, kind: existing.kind, filters: existing.filters, status: existing.status };
      const updated = await tx.crmSegment.update({
        where: { id },
        data: {
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          ...(parsed.kind !== undefined ? { kind: parsed.kind } : {}),
          ...(parsed.filters !== undefined ? { filters: parsed.filters as Prisma.InputJsonValue } : {}),
          ...(parsed.status !== undefined ? { status: parsed.status } : {}),
          ...(parsed.organizerId !== undefined ? { organizerId: parsed.organizerId } : {}),
          version: { increment: 1 },
        },
      });
      const members = await this.segmentMembers(tx, updated, 10_000);
      const recomputed = await tx.crmSegment.update({ where: { id }, data: { memberCount: members.length } });
      await this.audit.record(tx, principal, {
        action: 'crm.segment.updated', entityType: 'crm_segment', entityId: id,
        organizerId: recomputed.organizerId, correlationId: correlation,
        before, after: this.presentSegment(recomputed),
      });
      return this.presentSegment(recomputed);
    }).then(async (result) => {
      await this.enqueueTrigger('segment_updated', { segmentId: id }, correlation, principal.id);
      return result;
    });
  }

  async recomputeSegment(principal: Principal, id: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.segments.manage');
    return this.database.withPrincipal(principal, async (tx) => {
      const segment = await tx.crmSegment.findUnique({ where: { id } });
      if (!segment) notFound('NOT_FOUND', 'Segment not found');
      if (!principal.isInternal && segment.ownerUserId !== principal.id) forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied for this segment');
      const members = await this.segmentMembers(tx, segment, 10_000);
      const updated = await tx.crmSegment.update({ where: { id }, data: { memberCount: members.length } });
      return this.presentSegment(updated);
    }).then(async (result) => {
      await this.enqueueTrigger('segment_updated', { segmentId: id }, correlationId(), principal.id);
      return result;
    });
  }

  async deleteSegment(principal: Principal, id: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.segments.manage');
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const segment = await tx.crmSegment.findUnique({ where: { id } });
      if (!segment) notFound('NOT_FOUND', 'Segment not found');
      if (!principal.isInternal && segment.ownerUserId !== principal.id) forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied for this segment');
      await tx.crmSegment.delete({ where: { id } });
      await this.audit.record(tx, principal, {
        action: 'crm.segment.deleted', entityType: 'crm_segment', entityId: id, organizerId: segment.organizerId,
        correlationId: correlation, before: { name: segment.name, kind: segment.kind },
      });
      return { deleted: true };
    });
  }

  /* ---------- templates ---------- */

  private async assertTemplateScope(principal: Principal, organizerId: string | null): Promise<void> {
    if (organizerId === null) {
      if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Platform templates are managed by internal operations only');
      return;
    }
    if (!principal.isInternal && !principal.organizerIds.includes(organizerId)) {
      forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied for this organizer');
    }
    await this.assertOrganizerExists(principal, organizerId);
  }

  private async assertOrganizerExists(principal: Principal, organizerId: string): Promise<void> {
    const organizer = await this.database.withPrincipal(principal, (tx) => tx.organizer.findUnique({ where: { id: organizerId }, select: { id: true } }));
    if (!organizer) notFound('NOT_FOUND', 'Organizer not found');
  }

  async listTemplates(principal: Principal): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.campaigns.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const where = principal.isInternal ? {} : { organizerId: { in: principal.organizerIds } };
      const templates = await tx.crmEmailTemplate.findMany({
        where, orderBy: { updatedAt: 'desc' }, take: 100,
        select: { id: true, name: true, kind: true, subject: true, active: true, organizerId: true, version: true, createdAt: true, updatedAt: true },
      });
      return { items: templates };
    });
  }

  async createTemplate(principal: Principal, input: unknown): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.campaigns.manage');
    const parsed = crmTemplateCreateSchema.parse(input);
    await this.assertTemplateScope(principal, parsed.organizerId ?? null);

    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const created = await tx.crmEmailTemplate.create({
        data: {
          name: parsed.name, kind: parsed.kind, subject: parsed.subject, bodyHtml: parsed.bodyHtml,
          organizerId: parsed.organizerId ?? null, createdBy: principal.id,
        },
      });
      await this.audit.record(tx, principal, {
        action: 'crm.template.created', entityType: 'crm_email_template', entityId: created.id,
        organizerId: parsed.organizerId ?? null, correlationId: correlation,
        after: { name: created.name, kind: created.kind, organizerId: created.organizerId },
      });
      return { ...this.presentTemplate(created) };
    });
  }

  private presentTemplate(template: any): Record<string, unknown> {
    return {
      id: template.id, name: template.name, kind: template.kind, subject: template.subject,
      active: template.active, organizerId: template.organizerId, version: template.version,
      createdAt: iso(template.createdAt), updatedAt: iso(template.updatedAt),
    };
  }

  async updateTemplate(principal: Principal, id: string, input: unknown): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.campaigns.manage');
    const parsed = crmTemplateUpdateSchema.parse(input);
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const existing = await tx.crmEmailTemplate.findUnique({ where: { id } });
      if (!existing) notFound('NOT_FOUND', 'Template not found');
      if (!principal.isInternal && existing.createdBy !== principal.id && !principal.organizerIds.includes(existing.organizerId ?? '')) {
        forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied for this template');
      }
      const updated = await tx.crmEmailTemplate.update({
        where: { id },
        data: {
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          ...(parsed.kind !== undefined ? { kind: parsed.kind } : {}),
          ...(parsed.subject !== undefined ? { subject: parsed.subject } : {}),
          ...(parsed.bodyHtml !== undefined ? { bodyHtml: parsed.bodyHtml } : {}),
          ...(parsed.active !== undefined ? { active: parsed.active } : {}),
          version: { increment: 1 },
        },
      });
      await this.audit.record(tx, principal, {
        action: 'crm.template.updated', entityType: 'crm_email_template', entityId: id,
        organizerId: existing.organizerId, correlationId: correlation,
        before: { name: existing.name, kind: existing.kind, subject: existing.subject, active: existing.active },
        after: this.presentTemplate(updated),
      });
      return this.presentTemplate(updated);
    });
  }

  async deleteTemplate(principal: Principal, id: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.campaigns.manage');
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const existing = await tx.crmEmailTemplate.findUnique({ where: { id } });
      if (!existing) notFound('NOT_FOUND', 'Template not found');
      if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Templates are managed by internal operations only');
      await tx.crmEmailTemplate.delete({ where: { id } });
      await this.audit.record(tx, principal, {
        action: 'crm.template.deleted', entityType: 'crm_email_template', entityId: id,
        correlationId: correlation, before: { name: existing.name },
      });
      return { deleted: true };
    });
  }

  /* ---------- campaigns ---------- */

  private async relationsForEvent(tx: any, eventId: string): Promise<{ event: any; organizerId: string }> {
    const event = await tx.event.findUnique({
      where: { id: eventId },
      select: { id: true, title: true, slug: true, organizerId: true, status: true, startsAt: true, venue: { select: { city: true, state: true } } },
    });
    if (!event) notFound('NOT_FOUND', 'Event not found');
    return { event, organizerId: event.organizerId };
  }

  async listCampaigns(principal: Principal): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.campaigns.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const where = principal.isInternal ? {} : {
        OR: [
          { createdBy: principal.id },
          { organizerId: { in: principal.organizerIds } },
        ],
      };
      const campaigns = await tx.crmCampaign.findMany({
        where, orderBy: { updatedAt: 'desc' }, take: 100,
        select: { id: true, name: true, kind: true, status: true, organizerId: true, eventId: true, segmentId: true, templateId: true, scheduledAt: true, startedAt: true, completedAt: true, version: true, createdAt: true, updatedAt: true, createdBy: true },
      });
      return { items: campaigns, total: campaigns.length };
    });
  }

  private presentCampaign(campaign: any): Record<string, unknown> {
    return {
      id: campaign.id,
      name: campaign.name,
      kind: campaign.kind,
      status: campaign.status,
      organizerId: campaign.organizerId ?? null,
      eventId: campaign.eventId ?? null,
      segmentId: campaign.segmentId ?? null,
      templateId: campaign.templateId ?? null,
      scheduledAt: iso(campaign.scheduledAt) ?? null,
      startedAt: iso(campaign.startedAt) ?? null,
      completedAt: iso(campaign.completedAt) ?? null,
      version: campaign.version,
      createdAt: iso(campaign.createdAt),
      updatedAt: iso(campaign.updatedAt),
    };
  }

  async createCampaign(principal: Principal, input: unknown): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.campaigns.manage');
    const parsed = crmCampaignCreateSchema.parse(input);
    if (parsed.kind === 'INSTITUTION' && !principal.isInternal) {
      forbidden('INTERNAL_ACCESS_REQUIRED', 'Institutional campaigns are managed by internal operations only');
    }
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      let organizerId: string | null = parsed.organizerId ?? null;
      if (parsed.kind === 'EVENT' && parsed.eventId) {
        const event = await tx.event.findUnique({ where: { id: parsed.eventId }, select: { organizerId: true, status: true } });
        if (!event) notFound('NOT_FOUND', 'Event not found');
        organizerId = event.organizerId;
      }
      if (parsed.kind === 'SEGMENT' && parsed.segmentId) {
        const segment = await tx.crmSegment.findUnique({ where: { id: parsed.segmentId }, select: { ownerUserId: true, organizerId: true } });
        if (!segment) notFound('NOT_FOUND', 'Segment not found');
        if (!principal.isInternal && segment.ownerUserId !== principal.id) {
          forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied for this segment');
        }
        organizerId = parsed.organizerId ?? segment.organizerId ?? null;
      }
      if (parsed.kind === 'ORGANIZER' && organizerId === null && !principal.isInternal) {
        organizerId = principal.organizerIds[0] ?? null;
      }
      if (parsed.kind === 'ORGANIZER' && organizerId !== null && !principal.isInternal
        && !principal.organizerIds.includes(organizerId)) {
        forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied for this organizer');
      }
      if (parsed.organizerId && !principal.isInternal && !principal.organizerIds.includes(parsed.organizerId)) {
        forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied for this organizer');
      }
      if (parsed.kind === 'EVENT' && !principal.isInternal && organizerId !== null && !principal.organizerIds.includes(organizerId)) {
        forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied for this event');
      }
      if (parsed.kind === 'INSTITUTION' && !principal.isInternal) {
        forbidden('INTERNAL_ACCESS_REQUIRED', 'Institutional campaigns are managed by internal operations only');
      }
      if (parsed.kind === 'ORGANIZER' && organizerId === null && !principal.isInternal) {
        forbidden('ORGANIZER_SCOPE_DENIED', 'An organizer is required for this campaign');
      }
      if (parsed.templateId) {
        const template = await tx.crmEmailTemplate.findUnique({ where: { id: parsed.templateId }, select: { id: true, organizerId: true } });
        if (!template) notFound('NOT_FOUND', 'Template not found');
        if (!principal.isInternal && template.organizerId !== null && !principal.organizerIds.includes(template.organizerId)) {
          forbidden('ORGANIZER_SCOPE_DENIED', 'Permission denied for this template');
        }
      }
      if (parsed.scheduledAt) {
        const scheduled = new Date(parsed.scheduledAt);
        if (scheduled.getTime() <= Date.now() - 60_000) {
          badRequest('SCHEDULE_IN_PAST', 'scheduledAt must be in the future');
        }
      }
      const created = await tx.crmCampaign.create({
        data: {
          name: parsed.name,
          kind: parsed.kind,
          organizerId,
          eventId: parsed.kind === 'EVENT' ? parsed.eventId ?? null : null,
          segmentId: parsed.kind === 'SEGMENT' ? parsed.segmentId ?? null : null,
          templateId: parsed.templateId ?? null,
          status: parsed.scheduledAt ? 'SCHEDULED' : 'DRAFT',
          scheduledAt: parsed.scheduledAt ? new Date(parsed.scheduledAt) : null,
          createdBy: principal.id,
        },
      });
      await this.audit.record(tx, principal, {
        action: 'crm.campaign.created', entityType: 'crm_campaign', entityId: created.id,
        organizerId, correlationId: correlation,
        after: { name: created.name, kind: created.kind, status: created.status },
      });
      return this.presentCampaign(created);
    });
  }

  private async resolveCampaignRecipients(
    tx: any,
    campaign: { kind: string; eventId: string | null; organizerId: string | null; segmentId: string | null; status?: string },
  ): Promise<{ userId: string; email: string | null }[]> {
    if (campaign.kind === 'SEGMENT' && campaign.segmentId) {
      const segment = await tx.crmSegment.findUnique({ where: { id: campaign.segmentId } });
      if (!segment) notFound('NOT_FOUND', 'Segment not found');
      if (segment.status !== 'ACTIVE') throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, 'SEGMENT_INACTIVE', 'Segment is not active');
      const members = await this.segmentMembers(tx, segment, 500);
      return members.map((member) => ({ userId: member.userId, email: member.email ?? '' }));
    }
    if (campaign.kind === 'EVENT' && campaign.eventId) {
      const orders = await tx.order.findMany({
        where: { eventId: campaign.eventId, status: 'PAID' },
        select: { buyerUserId: true, paidAt: true },
      });
      const userIds = [...new Set(orders.map((order: any) => order.buyerUserId))];
      const users = await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true } });
      return users.map((user: any) => ({ userId: user.id, email: user.email }));
    }
    if (campaign.kind === 'ORGANIZER' && campaign.organizerId) {
      const events = await tx.event.findMany({ where: { organizerId: campaign.organizerId }, select: { id: true } });
      const eventIds = events.map((event: any) => event.id);
      if (eventIds.length === 0) return [];
      const orders = await tx.order.findMany({
        where: { eventId: { in: eventIds }, status: 'PAID' },
        select: { buyerUserId: true },
      });
      const userIds = [...new Set(orders.map((order: any) => order.buyerUserId))];
      const users = await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true } });
      return users.map((user: any) => ({ userId: user.id, email: user.email }));
    }
    if (campaign.kind === 'INSTITUTION') {
      const users = await tx.user.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true, email: true },
      });
      return users.map((user: any) => ({ userId: user.id, email: user.email }));
    }
    return [];
  }

  private async dedupeAndSuppress(
    tx: any,
    recipients: { userId: string; email: string | null }[],
  ): Promise<{ eligible: { userId: string; email: string }[]; suppressed: number; noConsent: number }> {
    const eligible: { userId: string; email: string }[] = [];
    let suppressed = 0;
    let noConsent = 0;
    for (const recipient of recipients) {
      const email = (recipient.email ?? '').trim().toLowerCase();
      if (!email) { suppressed += 1; continue; } // Without email, never a recipient.
      const prefs = await tx.newsletterPreference.findFirst({ where: { userId: recipient.userId }, select: { consent: true } });
      // Newsletter preference determines consent. If absent, the buyer has not consented.
      if (!prefs || prefs.consent === false) { noConsent += 1; continue; }
      const suppression = await tx.crmSuppression.findFirst({
        where: { OR: [{ userId: recipient.userId, contactType: 'USER' }, { email, contactType: 'EMAIL' }] },
        select: { id: true },
      });
      if (suppression) { suppressed += 1; continue; }
      eligible.push({ userId: recipient.userId, email });
    }
    return { eligible, suppressed, noConsent };
  }

  async getCampaign(principal: Principal, id: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.campaigns.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const campaign = await tx.crmCampaign.findUnique({
        where: { id },
        select: { id: true, name: true, kind: true, status: true, organizerId: true, eventId: true, segmentId: true, templateId: true, scheduledAt: true, startedAt: true, completedAt: true, version: true, createdAt: true, updatedAt: true, createdBy: true },
      });
      if (!campaign) notFound('NOT_FOUND', 'Campaign not found');
      if (!principal.isInternal && campaign.organizerId !== null && !principal.organizerIds.includes(campaign.organizerId)) {
        notFound('NOT_FOUND', 'Campaign not found');
      }
      if (!principal.isInternal && campaign.organizerId === null && campaign.createdBy !== principal.id) {
        notFound('NOT_FOUND', 'Campaign not found');
      }
      const deliveries = await tx.crmCampaignDelivery.findMany({ where: { campaignId: id }, select: { status: true } });
      const byStatus = deliveries.reduce((acc: Record<string, number>, delivery: any) => {
        acc[delivery.status] = (acc[delivery.status] ?? 0) + 1;
        return acc;
      }, {});
      return { ...this.presentCampaign(campaign), byStatus, deliveryCount: deliveries.length };
    });
  }

  async updateCampaign(principal: Principal, id: string, input: unknown): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.campaigns.manage');
    const parsed = crmCampaignUpdateSchema.parse(input);
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const existing = await tx.crmCampaign.findUnique({ where: { id } });
      if (!existing) notFound('NOT_FOUND', 'Campaign not found');
      if (!principal.isInternal && existing.createdBy !== principal.id) {
        notFound('NOT_FOUND', 'Campaign not found');
      }
      if (!['DRAFT', 'SCHEDULED', 'PAUSED'].includes(existing.status)) {
        badRequest('CAMPAIGN_STATUS_READ_ONLY', 'Only DRAFT/SCHEDULED/PAUSED campaigns can be updated');
      }
      if (parsed.scheduledAt === null) {
        const updated = await tx.crmCampaign.update({ where: { id }, data: { scheduledAt: null, status: 'DRAFT', version: { increment: 1 } } });
        return this.presentCampaign(updated);
      }
      if (parsed.scheduledAt && new Date(parsed.scheduledAt).getTime() <= Date.now() - 60_000) {
        badRequest('SCHEDULE_IN_PAST', 'scheduledAt must be in the future');
      }
      const updated = await tx.crmCampaign.update({
        where: { id },
        data: {
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          ...(parsed.eventId !== undefined ? { eventId: parsed.eventId } : {}),
          ...(parsed.segmentId !== undefined ? { segmentId: parsed.segmentId } : {}),
          ...(parsed.templateId !== undefined ? { templateId: parsed.templateId } : {}),
          ...(parsed.scheduledAt !== undefined ? { scheduledAt: parsed.scheduledAt ? new Date(parsed.scheduledAt) : null } : {}),
          ...(parsed.scheduledAt !== undefined && parsed.scheduledAt ? { status: 'SCHEDULED' } : {}),
          ...(parsed.scheduledAt === null ? { status: 'DRAFT' } : {}),
          version: { increment: 1 },
        },
      });
      await this.audit.record(tx, principal, {
        action: 'crm.campaign.updated', entityType: 'crm_campaign', entityId: id,
        organizerId: existing.organizerId, correlationId: correlation,
        before: { name: existing.name, status: existing.status, scheduledAt: iso(existing.scheduledAt) },
        after: this.presentCampaign(updated),
      });
      return this.presentCampaign(updated);
    });
  }

  async scheduleCampaign(principal: Principal, id: string, input: unknown): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.campaigns.manage');
    const parsed = crmCampaignScheduleSchema.parse(input);
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const existing = await tx.crmCampaign.findUnique({ where: { id } });
      if (!existing) notFound('NOT_FOUND', 'Campaign not found');
      if (!principal.isInternal && existing.createdBy !== principal.id) notFound('NOT_FOUND', 'Campaign not found');
      if (!['DRAFT', 'SCHEDULED', 'PAUSED'].includes(existing.status)) {
        badRequest('CAMPAIGN_STATUS_READ_ONLY', 'Only DRAFT/SCHEDULED/PAUSED campaigns can be scheduled');
      }
      const scheduledAt = parsed.scheduledAt ? new Date(parsed.scheduledAt) : null;
      if (scheduledAt && scheduledAt.getTime() <= Date.now() - 60_000) {
        badRequest('SCHEDULE_IN_PAST', 'scheduledAt must be in the future');
      }
      const updated = await tx.crmCampaign.update({
        where: { id },
        data: {
          scheduledAt,
          status: scheduledAt ? 'SCHEDULED' : 'DRAFT',
          startedAt: null,
          completedAt: null,
          version: { increment: 1 },
        },
      });
      await this.audit.record(tx, principal, {
        action: 'crm.campaign.scheduled', entityType: 'crm_campaign', entityId: id,
        organizerId: existing.organizerId, correlationId: correlation,
        before: { status: existing.status, scheduledAt: iso(existing.scheduledAt) },
        after: { status: updated.status, scheduledAt: iso(updated.scheduledAt) },
      });
      return this.presentCampaign(updated);
    });
  }

  async deleteCampaign(principal: Principal, id: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.campaigns.manage');
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const existing = await tx.crmCampaign.findUnique({ where: { id } });
      if (!existing) notFound('NOT_FOUND', 'Campaign not found');
      if (!principal.isInternal && existing.createdBy !== principal.id) notFound('NOT_FOUND', 'Campaign not found');
      if (!['DRAFT', 'PAUSED'].includes(existing.status)) {
        badRequest('CAMPAIGN_STATUS_READ_ONLY', 'Only DRAFT/PAUSED campaigns can be deleted');
      }
      await tx.crmCampaign.delete({ where: { id } });
      await this.audit.record(tx, principal, {
        action: 'crm.campaign.deleted', entityType: 'crm_campaign', entityId: id,
        organizerId: existing.organizerId, correlationId: correlation,
        before: { name: existing.name, kind: existing.kind },
      });
      return { deleted: true };
    });
  }

  async previewCampaign(principal: Principal, id: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.campaigns.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const campaign = await tx.crmCampaign.findUnique({ where: { id } });
      if (!campaign) notFound('NOT_FOUND', 'Campaign not found');
      let template: { subject: string; bodyHtml: string } | null = null;
      if (campaign.templateId) {
        template = await tx.crmEmailTemplate.findUnique({ where: { id: campaign.templateId }, select: { subject: true, bodyHtml: true } });
      }
      const recipients = await this.resolveCampaignRecipients(tx, campaign);
      const { eligible, suppressed, noConsent } = await this.dedupeAndSuppress(tx, recipients);
      return {
        campaignId: id,
        name: campaign.name,
        kind: campaign.kind,
        template: template ? { subject: template.subject, bodyHtml: template.bodyHtml.slice(0, 2000) } : null,
        recipientsTotal: recipients.length,
        recipientsEligible: eligible.length,
        suppressed,
        noConsent,
        scheduledAt: iso(campaign.scheduledAt) ?? null,
        basis: 'observed',
      };
    });
  }

  /**
   * Delivery core shared between the principal-facing send and the automation
   * engine. Never creates records for unsent recipients. When the email
   * provider is unconfigured every send ends FAILED honestly — no delivery,
   * no fake acknowledgement.
   */
  private async deliverCampaign(
    tx: any,
    campaign: any,
  ): Promise<{ sent: number; failed: number; suppressed: number; recipients: number }> {
    const recipients = await this.resolveCampaignRecipients(tx, campaign);
    const { eligible, suppressed, noConsent } = await this.dedupeAndSuppress(tx, recipients);
    // Load the campaign template so the real subject/body is sent when a
    // provider is configured — never an unrelated placeholder.
    let template: { subject: string; bodyHtml: string } | null = null;
    if (campaign.templateId) {
      template = await tx.crmEmailTemplate.findUnique({
        where: { id: campaign.templateId },
        select: { subject: true, bodyHtml: true },
      });
    }
    const already = new Set((await tx.crmCampaignDelivery.findMany({ where: { campaignId: campaign.id }, select: { userId: true } }))
      .map((delivery: any) => delivery.userId).filter(Boolean));
    let sent = 0;
    let failed = 0;
    for (const recipient of eligible) {
      if (already.has(recipient.userId)) continue; // Idempotent: do not redeliver.
      const delivery = await tx.crmCampaignDelivery.create({
        data: { campaignId: campaign.id, contactType: 'USER', userId: recipient.userId, email: recipient.email, status: 'QUEUED', provider: this.emailProvider.code },
      });
      let result: EmailSenderResult | null = null;
      let attemptsUsed = 0;
      for (let attempt = 1; attempt <= EMAIL_SEND_MAX_ATTEMPTS; attempt += 1) {
        attemptsUsed = attempt;
        try {
          result = await this.emailProvider.send({
            to: recipient.email,
            subject: template?.subject ?? campaign.name,
            bodyHtml: template?.bodyHtml ?? '',
            headAndBody: false,
          });
        } catch (error) {
          result = { provider: this.emailProvider.code, providerMessageId: null, status: 'failed', errorCode: error instanceof Error ? error.name : 'UNKNOWN' };
        }
        if (result.status === 'sent') break;
        if (!isTransientEmailError(result.errorCode) || attempt >= EMAIL_SEND_MAX_ATTEMPTS) break;
        await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs(attempt)));
      }
      if (result && result.status === 'sent') {
        await tx.crmCampaignDelivery.update({ where: { id: delivery.id }, data: { status: 'SENT', providerMessageId: result.providerMessageId, sentAt: new Date(), attempts: attemptsUsed } });
        sent += 1;
      } else {
        const errorCode = result?.errorCode ?? 'PROVIDER_NOT_CONFIGURED';
        await tx.crmCampaignDelivery.update({ where: { id: delivery.id }, data: { status: 'FAILED', lastErrorCode: errorCode, attempts: attemptsUsed } });
        failed += 1;
        // Auto-suppress invalid addresses: a hard bounce never retries later.
        if (errorCode === 'HARD_BOUNCE' || errorCode === 'BOUNCED') {
          const contactKey = `user:${recipient.userId}`;
          await tx.crmSuppression.upsert({
            where: { contactKey },
            update: { reason: errorCode === 'HARD_BOUNCE' ? 'hard_bounce' : 'bounced', source: 'email_provider' },
            create: { contactType: 'USER', contactKey, userId: recipient.userId, email: recipient.email, reason: errorCode === 'HARD_BOUNCE' ? 'hard_bounce' : 'bounced', source: 'email_provider' },
          }).catch(() => {});
        }
      }
    }
    const finalStatus = sent > 0 ? 'SENT' : 'FAILED';
    await tx.crmCampaign.update({
      where: { id: campaign.id },
      data: { status: finalStatus, completedAt: new Date(), version: { increment: 1 } },
    });
    return { sent, failed, suppressed: suppressed + noConsent, recipients: eligible.length };
  }

  async sendCampaign(principal: Principal, id: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.campaigns.manage');
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const campaign = await tx.crmCampaign.findUnique({ where: { id } });
      if (!campaign) notFound('NOT_FOUND', 'Campaign not found');
      if (!principal.isInternal && campaign.createdBy !== principal.id) notFound('NOT_FOUND', 'Campaign not found');
      if (!['DRAFT', 'SCHEDULED'].includes(campaign.status)) {
        badRequest('CAMPAIGN_STATUS_READ_ONLY', 'Only DRAFT/SCHEDULED campaigns can be sent');
      }
      await tx.crmCampaign.update({ where: { id }, data: { status: 'SENDING', startedAt: new Date() } });
      const result = await this.deliverCampaign(tx, campaign);
      // Campaign started: enqueue automations outside the mutation context.
      await this.enqueueTrigger('campaign_started', { campaignId: id, ruleId: null }, correlation, principal.id);
      const updated = await tx.crmCampaign.findUnique({ where: { id } });
      if (result.sent > 0) {
        await this.audit.record(tx, principal, {
          action: 'crm.campaign.sent', entityType: 'crm_campaign', entityId: id, organizerId: campaign.organizerId,
          correlationId: correlation, after: { sent: result.sent, failed: result.failed, suppressed: result.suppressed },
        });
      } else {
        await this.audit.record(tx, principal, {
          action: 'crm.campaign.failed', entityType: 'crm_campaign', entityId: id, organizerId: campaign.organizerId,
          correlationId: correlation, after: { status: updated?.status, failed: result.failed, suppressed: result.suppressed },
        });
      }
      const event = campaign.kind === 'EVENT' ? campaign.eventId : null;
      const sentDeliveries = await tx.crmCampaignDelivery.findMany({ where: { campaignId: id, status: 'SENT' }, select: { userId: true } });
      for (const delivery of sentDeliveries) {
        if (!delivery.userId) continue;
        await tx.crmInteraction.create({
          data: { userId: delivery.userId, organizerId: campaign.organizerId ?? null, eventId: event, campaignId: id, kind: 'campaign_sent', correlationId: correlation, payload: { provider: this.emailProvider.code, status: 'sent' } },
        }).catch(() => {});
      }
      return {
        campaignId: id,
        status: updated?.status ?? campaign.status,
        sent: result.sent,
        failed: result.failed,
        suppressed: result.suppressed,
        recipients: result.recipients,
        provider: this.emailProvider.code,
        providerReady: this.emailProvider.ready,
      };
    });
  }

  async campaignResults(principal: Principal, id: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.campaigns.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const campaign = await tx.crmCampaign.findUnique({ where: { id } });
      if (!campaign) notFound('NOT_FOUND', 'Campaign not found');
      const deliveries = await tx.crmCampaignDelivery.findMany({ where: { campaignId: id }, select: { status: true, sentAt: true, deliveredAt: true, openedAt: true, clickedAt: true, lastErrorCode: true } });
      const counts = deliveries.reduce((acc: Record<string, number>, delivery: any) => {
        acc[delivery.status] = (acc[delivery.status] ?? 0) + 1;
        return acc;
      }, {});
      const opens = deliveries.filter((delivery: any) => delivery.openedAt).length;
      const clicks = deliveries.filter((delivery: any) => delivery.clickedAt).length;
      const sent = deliveries.filter((delivery: any) => delivery.status === 'SENT' || delivery.status === 'DELIVERED' || delivery.status === 'OPENED' || delivery.status === 'CLICKED').length;
      const failures = deliveries.filter((delivery: any) => delivery.status === 'FAILED').length;
      return {
        campaignId: id,
        status: campaign.status,
        deliveries: deliveries.length,
        sent,
        delivered: counts['DELIVERED'] ?? 0,
        opened: opens,
        clicked: clicks,
        failed: failures,
        suppressed: counts['SUPPRESSED'] ?? 0,
        byStatus: counts,
        basis: 'observed',
      };
    });
  }

  /* ---------- suppressions ---------- */

  async listSuppressions(principal: Principal): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.admin.manage');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Suppressions are managed by internal operations only');
    return this.database.withPrincipal(principal, async (tx) => {
      const items = await tx.crmSuppression.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
      return { items: items.map((item) => ({
        id: item.id,
        contactType: item.contactType,
        userId: item.userId,
        email: item.email,
        reason: item.reason,
        source: item.source,
        createdAt: iso(item.createdAt),
      })) };
    });
  }

  async addSuppression(principal: Principal, input: unknown): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.admin.manage');
    const parsed = crmSuppressSchema.parse(input);
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Suppressions are managed by internal operations only');
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const user = parsed.userId ? await tx.user.findUnique({ where: { id: parsed.userId }, select: { id: true, email: true } }) : null;
      if (parsed.contactType === 'USER' && !user) notFound('NOT_FOUND', 'Buyer not found');
      const email = parsed.contactType === 'USER' ? (user?.email ?? null) : (parsed.email ?? null);
      const contactKey = parsed.contactType === 'USER' ? `user:${parsed.userId}` : `email:${(parsed.email ?? '').toLowerCase()}`;
      const created = await tx.crmSuppression.upsert({
        where: { contactKey },
        update: { reason: parsed.reason, source: parsed.source },
        create: {
          contactType: parsed.contactType, contactKey, userId: parsed.userId ?? null, email: email ? email.toLowerCase() : null,
          reason: parsed.reason, source: parsed.source, createdBy: principal.id,
        },
      });
      await this.audit.record(tx, principal, {
        action: 'crm.suppression.created', entityType: 'crm_suppression', entityId: created.id, correlationId: correlation,
        after: { contactKey, reason: created.reason, source: created.source },
      });
      return { id: created.id, contactType: created.contactType, contactKey: created.contactKey, reason: created.reason, source: created.source, createdAt: iso(created.createdAt) };
    });
  }

  async deleteSuppression(principal: Principal, id: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.admin.manage');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Suppressions are managed by internal operations only');
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const existing = await tx.crmSuppression.findUnique({ where: { id } });
      if (!existing) notFound('NOT_FOUND', 'Suppression not found');
      await tx.crmSuppression.delete({ where: { id } });
      await this.audit.record(tx, principal, {
        action: 'crm.suppression.deleted', entityType: 'crm_suppression', entityId: id, correlationId: correlation,
        before: { contactKey: existing.contactKey, reason: existing.reason },
      });
      return { deleted: true };
    });
  }

  /**
   * Suppression used by the newsletter unsubscribe path — best-effort, never throws.
   * Caller controls the database context; the write only flips consent.
   */
  async recordNewsletterSuppression(tx: { crmSuppression: { upsert: any }, user: { findFirst: any } }, email: string, actorUserId: string | null): Promise<void> {
    try {
      const normalized = email.trim().toLowerCase();
      const contactKey = `email:${normalized}`;
      await tx.crmSuppression.upsert({
        where: { contactKey },
        update: { reason: 'unsubscribed', source: 'newsletter' },
        create: {
          contactType: 'EMAIL', contactKey, userId: actorUserId ?? null, email: normalized,
          reason: 'unsubscribed', source: 'newsletter', createdBy: actorUserId ?? null,
        },
      });
    } catch (error) {
      this.logger.error(JSON.stringify({ event: 'crm.suppression_write_failed', errorName: error instanceof Error ? error.name : 'UnknownError', error: error instanceof Error ? error.message : String(error) }));
    }
  }

  /* ---------- email provider (admin + webhooks) ---------- */

  async listProviders(principal: Principal): Promise<{ providers: EmailProviderPresentation[] }> {
    this.authorization.assert(principal, 'crm.admin.manage');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Provider configuration is internal-only');
    return { providers: [emailProviderStatus()] };
  }

  async checkProviderConnectivity(principal: Principal): Promise<EmailConnectivityResult> {
    this.authorization.assert(principal, 'crm.admin.manage');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Provider connectivity checks are internal-only');
    return checkEmailProviderConnectivity();
  }

  /**
   * Process an inbound email-provider webhook (delivery/bounce/rejection).
   * Never trusts an unsigned payload: the HMAC signature is required and the
   * secret is server-only. Unconfigured providers refuse honestly.
   */
  async processEmailWebhook(rawBody: Buffer | undefined, headers: Record<string, string | string[] | undefined>): Promise<{ received: true; duplicate: boolean; applied: boolean }> {
    const status = emailProviderStatus();
    if (!status.configured) {
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PROVIDER_NOT_CONFIGURED', 'No email provider is configured; webhook processing is disabled');
    }
    if (!verifyEmailWebhookSignature(rawBody, headers, process.env.EMAIL_WEBHOOK_SECRET)) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'Invalid webhook signature');
    }
    const payload = emailWebhookPayload(rawBody);
    const parsed = crmEmailWebhookEventSchema.safeParse(payload);
    if (!parsed.success) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'WEBHOOK_PAYLOAD_INVALID', 'Webhook payload is invalid');
    }
    const event = parsed.data;
    return this.database.withSystem(async (tx) => {
      // Idempotency: an event with the same provider message id is a duplicate.
      if (event.providerMessageId) {
        const existing = await tx.crmCampaignDelivery.findFirst({ where: { providerMessageId: event.providerMessageId }, select: { id: true, status: true, lastErrorCode: true } });
        if (existing) {
          // Distinguish processed vs duplicate vs no-op.
          if (event.event === 'delivered' && existing.status === 'DELIVERED') return { received: true as const, duplicate: true as const, applied: false };
          if (event.event === 'hard_bounce' && existing.lastErrorCode === 'HARD_BOUNCE') return { received: true as const, duplicate: true as const, applied: false };
          // Same message id, newer event: fall through and apply.
        }
      }
      // Locate the delivery — providerMessageId first, then scoped match.
      const scopedWhere: Record<string, unknown> = { campaignId: event.campaignId! };
      if (event.email) scopedWhere.email = event.email;
      else if (event.userId) scopedWhere.userId = event.userId;
      const delivery = event.providerMessageId
        ? await tx.crmCampaignDelivery.findFirst({ where: { providerMessageId: event.providerMessageId } })
        : await tx.crmCampaignDelivery.findFirst({
          where: scopedWhere,
          orderBy: { createdAt: 'desc' },
        });
      if (!delivery) return { received: true as const, duplicate: false, applied: false };

      const now = new Date();
      const update: { status: string; deliveredAt?: Date; openedAt?: Date; clickedAt?: Date; lastErrorCode?: string | null; suppressedReason?: string | null } = { status: delivery.status };
      switch (event.event) {
        case 'delivered': update.status = 'DELIVERED'; update.deliveredAt = now; break;
        case 'opened': update.status = 'OPENED'; update.openedAt = now; break;
        case 'clicked': update.status = 'CLICKED'; update.clickedAt = now; break;
        case 'failed': update.status = 'FAILED'; update.lastErrorCode = event.reason ?? 'PROVIDER_DELIVERY_FAILED'; break;
        case 'hard_bounce': update.status = 'FAILED'; update.lastErrorCode = 'HARD_BOUNCE'; update.suppressedReason = 'hard_bounce'; break;
        case 'rejected': update.status = 'FAILED'; update.lastErrorCode = 'REJECTED'; update.suppressedReason = 'bounced'; break;
      }
      await tx.crmCampaignDelivery.update({ where: { id: delivery.id }, data: update });

      if (event.event === 'hard_bounce' || event.event === 'rejected') {
        // Auto-suppress invalid addresses: they never become eligible again.
        const contactType = delivery.userId ? 'USER' : 'EMAIL';
        const contactKey = delivery.userId ? `user:${delivery.userId}` : `email:${(delivery.email ?? event.email ?? '').toLowerCase()}`;
        if (contactKey) {
          await tx.crmSuppression.upsert({
            where: { contactKey },
            update: { reason: event.event === 'hard_bounce' ? 'hard_bounce' : 'bounced', source: 'email_provider' },
            create: {
              contactType, contactKey, userId: delivery.userId ?? null, email: delivery.email ?? event.email ?? null,
              reason: event.event === 'hard_bounce' ? 'hard_bounce' : 'bounced', source: 'email_provider',
            },
          }).catch(() => {});
        }
      }
      return { received: true as const, duplicate: false, applied: true };
    });
  }

  /* ---------- automations ---------- */

  async listAutomations(principal: Principal): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.automations.read');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Automations are managed by internal operations only');
    return this.database.withPrincipal(principal, async (tx) => {
      const rules = await tx.crmAutomationRule.findMany({
        orderBy: { updatedAt: 'desc' }, take: 200,
        select: { id: true, name: true, trigger: true, action: true, config: true, enabled: true, organizerId: true, version: true, createdAt: true, updatedAt: true },
      });
      return { items: rules };
    });
  }

  async createAutomation(principal: Principal, input: unknown): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.automations.manage');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Automations are managed by internal operations only');
    const parsed = crmAutomationRuleCreateSchema.parse(input);
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      if (parsed.action === 'update_segment' && typeof parsed.config.segmentId === 'string') {
        const segment = await tx.crmSegment.findUnique({ where: { id: parsed.config.segmentId as string }, select: { id: true } });
        if (!segment) notFound('NOT_FOUND', 'Segment not found');
      }
      if (parsed.action === 'send_email' && typeof parsed.config.templateId === 'string') {
        const template = await tx.crmEmailTemplate.findUnique({ where: { id: parsed.config.templateId as string }, select: { id: true } });
        if (!template) notFound('NOT_FOUND', 'Template not found');
      }
      const created = await tx.crmAutomationRule.create({
        data: { name: parsed.name, trigger: parsed.trigger, action: parsed.action, config: parsed.config as Prisma.InputJsonValue, enabled: parsed.enabled, ownerUserId: principal.id },
      });
      await this.audit.record(tx, principal, {
        action: 'crm.automation.created', entityType: 'crm_automation_rule', entityId: created.id, correlationId: correlation,
        after: { name: created.name, trigger: created.trigger, action: created.action },
      });
      return this.presentAutomation(created);
    });
  }

  private presentAutomation(rule: any): Record<string, unknown> {
    return {
      id: rule.id, name: rule.name, trigger: rule.trigger, action: rule.action,
      config: typeof rule.config === 'object' && rule.config !== null ? rule.config : {},
      enabled: rule.enabled, organizerId: rule.organizerId ?? null,
      version: rule.version, createdAt: iso(rule.createdAt), updatedAt: iso(rule.updatedAt),
    };
  }

  async getAutomation(principal: Principal, id: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.automations.read');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Automations are managed by internal operations only');
    return this.database.withPrincipal(principal, async (tx) => {
      const rule = await tx.crmAutomationRule.findUnique({ where: { id } });
      if (!rule) notFound('NOT_FOUND', 'Automation not found');
      return this.presentAutomation(rule);
    });
  }

  async updateAutomation(principal: Principal, id: string, input: unknown): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.automations.manage');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Automations are managed by internal operations only');
    const parsed = crmAutomationRuleUpdateSchema.parse(input);
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const existing = await tx.crmAutomationRule.findUnique({ where: { id } });
      if (!existing) notFound('NOT_FOUND', 'Automation not found');
      const updated = await tx.crmAutomationRule.update({
        where: { id },
        data: {
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          ...(parsed.trigger !== undefined ? { trigger: parsed.trigger } : {}),
          ...(parsed.action !== undefined ? { action: parsed.action } : {}),
          ...(parsed.config !== undefined ? { config: parsed.config as Prisma.InputJsonValue } : {}),
          ...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {}),
          version: { increment: 1 },
        },
      });
      await this.audit.record(tx, principal, {
        action: 'crm.automation.updated', entityType: 'crm_automation_rule', entityId: id, correlationId: correlation,
        before: { name: existing.name, trigger: existing.trigger, action: existing.action, enabled: existing.enabled },
        after: this.presentAutomation(updated),
      });
      return this.presentAutomation(updated);
    });
  }

  async deleteAutomation(principal: Principal, id: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.automations.manage');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Automations are managed by internal operations only');
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const existing = await tx.crmAutomationRule.findUnique({ where: { id } });
      if (!existing) notFound('NOT_FOUND', 'Automation not found');
      await tx.crmAutomationRule.delete({ where: { id } });
      await this.audit.record(tx, principal, {
        action: 'crm.automation.deleted', entityType: 'crm_automation_rule', entityId: id, correlationId: correlation,
        before: { name: existing.name, trigger: existing.trigger },
      });
      return { deleted: true };
    });
  }

  /**
   * Deriva uma chave de idempotência estável a partir do payload. Eventos
   * repetidos para a mesma entidade (mesmo pedido, evento, reembolso, batch)
   * não criam execuções duplicadas de automação.
   */
  private idempotencyKeyFor(trigger: string, payload: Record<string, unknown>): string | null {
    const parts = [trigger];
    const add = (key: string, value: unknown) => {
      if (Array.isArray(value)) {
        const joined = value.map((item) => String(item)).filter(Boolean).sort().join(',');
        if (joined) parts.push(`${key}[]:${joined}`);
        return;
      }
      if (typeof value === 'string' && value.trim()) parts.push(`${key}:${value}`);
      else if (typeof value === 'number' && Number.isFinite(value)) parts.push(`${key}:${value}`);
    };
    add('userId', payload.userId);
    add('orderId', payload.orderId);
    add('refundId', payload.refundId);
    add('eventId', payload.eventId);
    add('batchId', payload.batchId);
    add('batchIds', payload.batchIds);
    add('campaignId', payload.campaignId);
    add('segmentId', payload.segmentId);
    add('priceCents', payload.priceCents);
    return parts.length > 1 ? parts.join('|') : null;
  }

  /**
   * Enqueue an automation run for a trigger. Best-effort for business flows:
   * failures never break the operation that fired the trigger.
   */
  async enqueueTrigger(trigger: string, payload: Record<string, unknown>, correlation: string, _actorId: string | null): Promise<void> {
    if (!isCrmSegmentTriggerValid(trigger) && !(CRM_AUTOMATION_TRIGGERS as readonly string[]).includes(trigger)) return;
    const idempotencyKey = this.idempotencyKeyFor(trigger, payload);
    try {
      await this.database.withSystem(async (tx) => {
        const rules = await tx.crmAutomationRule.findMany({
          where: { enabled: true, trigger },
          select: { id: true, name: true, trigger: true, action: true, config: true, organizerId: true },
        });
        for (const rule of rules) {
          // event_near runs only fire when the event is inside the rule's
          // window (config.daysBefore days or 1 by default), including the
          // hour before the event starts. Rules beyond the window never
          // enqueue.
          if (trigger === 'event_near') {
            const startsAt = typeof payload.startsAt === 'string' ? new Date(payload.startsAt) : null;
            const ruleConfig = (rule.config ?? {}) as Record<string, unknown>;
            const daysBefore = typeof ruleConfig.daysBefore === 'number' && ruleConfig.daysBefore > 0 ? ruleConfig.daysBefore : 1;
            const now = new Date();
            const windowStart = new Date(now.getTime() - 60 * 60 * 1000);
            const windowEnd = new Date(now.getTime() + daysBefore * 24 * 60 * 60 * 1000);
            if (!startsAt || Number.isNaN(startsAt.getTime()) || startsAt < windowStart || startsAt > windowEnd) continue;
          }
          if (idempotencyKey) {
            const existing = await tx.crmAutomationRun.findUnique({
              where: { ruleId_idempotencyKey: { ruleId: rule.id, idempotencyKey } },
              select: { id: true },
            });
            if (existing) continue;
          }
          const triggerPayload: Record<string, unknown> = { ...payload, ruleId: rule.id };
          await tx.crmAutomationRun.create({
            data: {
              ruleId: rule.id,
              trigger: rule.trigger,
              action: rule.action,
              status: 'QUEUED',
              correlationId: correlation,
              idempotencyKey,
              payload: triggerPayload as Prisma.InputJsonValue,
            },
          });
        }
      });
    } catch (error) {
      this.logger.error(JSON.stringify({ event: 'crm.automation_enqueue_failed', trigger, errorName: error instanceof Error ? error.name : 'UnknownError' }));
    }
  }

  async runAutomationNow(principal: Principal, id: string): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.automations.manage');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Automations are managed by internal operations only');
    const rule = await this.database.withSystem((tx) => tx.crmAutomationRule.findUnique({ where: { id } }));
    if (!rule) notFound('NOT_FOUND', 'Automation not found');
    const correlation = correlationId();
    return this.processAutomation(id, rule, correlation);
  }

  async listAutomationRuns(principal: Principal, limit = 50): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.automations.read');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Automations are managed by internal operations only');
    return this.database.withPrincipal(principal, async (tx) => {
      const runs = await tx.crmAutomationRun.findMany({
        orderBy: { startedAt: 'desc' }, take: Math.min(limit, 200),
        select: { id: true, ruleId: true, trigger: true, action: true, status: true, attemptCount: true, errorCode: true, nextRetryAt: true, startedAt: true, finishedAt: true },
      });
      return { items: runs.map((run: any) => ({ ...run, nextRetryAt: iso(run.nextRetryAt), startedAt: iso(run.startedAt), finishedAt: iso(run.finishedAt) })) };
    });
  }

  async processAutomationQueue(principal: Principal, limit = 25): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.automations.manage');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Automational processing is internal-only');
    return this.database.withSystem(async (tx) => {
      const due = await tx.crmAutomationRun.findMany({
        where: {
          status: 'QUEUED',
          OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: new Date() } }],
        },
        orderBy: { nextRetryAt: 'asc' },
        take: Math.min(limit, 100),
      });
      const results: Record<string, unknown>[] = [];
      for (const run of due) {
        const rule = await tx.crmAutomationRule.findUnique({ where: { id: run.ruleId } });
        if (!rule || !rule.enabled) {
          await tx.crmAutomationRun.update({ where: { id: run.id }, data: { status: 'FAILED', errorCode: 'RULE_INACTIVE', finishedAt: new Date() } });
          results.push({ runId: run.id, status: 'FAILED', errorCode: 'RULE_INACTIVE' });
          continue;
        }
        const result = await this.processAutomation(rule.id, rule, run.correlationId, run);
        results.push({ runId: run.id, status: result.status, errorCode: result.errorCode ?? null, attempts: result.attempts });
      }
      return { processed: due.length, results, queueStatus: 'ok' };
    });
  }

  private async processAutomation(ruleId: string, rule: any, correlation: string, run?: any): Promise<{ status: string; errorCode?: string; attempts: number }> {
    const attempt = run ? (run.attemptCount ?? 1) : 1;
    const start = new Date();
    try {
      await this.database.withSystem(async (tx) => {
        if (run) {
          await tx.crmAutomationRun.update({ where: { id: run.id }, data: { status: 'PROCESSING', startedAt: start, attemptCount: attempt } });
        }
        await this.executeAutomationAction(tx, rule, correlation, run?.payload ?? null);
        if (run) {
          await tx.crmAutomationRun.update({ where: { id: run.id }, data: { status: 'DONE', finishedAt: new Date(), errorCode: null, nextRetryAt: null } });
        }
      });
      return { status: 'DONE', attempts: attempt };
    } catch (error) {
      const errorCode = error instanceof ApiException ? error.code : (error instanceof Error ? error.name : 'UNKNOWN');
      const nextAttempt = attempt + 1;
      const delayMs = Math.min(120_000 * Math.pow(2, attempt - 1), 3_600_000);
      await this.database.withSystem(async (tx) => {
        if (run) {
          await tx.crmAutomationRun.update({
            where: { id: run.id },
            data: {
              status: nextAttempt >= 5 ? 'FAILED' : 'QUEUED',
              attemptCount: nextAttempt,
              errorCode,
              nextRetryAt: nextAttempt >= 5 ? null : new Date(Date.now() + delayMs),
              finishedAt: nextAttempt >= 5 ? new Date() : null,
            },
          });
        }
      });
      return { status: nextAttempt >= 5 ? 'FAILED' : 'RETRY', errorCode, attempts: nextAttempt };
    }
  }

  private async executeAutomationAction(tx: any, rule: any, correlation: string, payload: Record<string, unknown> | null): Promise<void> {
    const config = (rule.config ?? {}) as Record<string, any>;
    switch (rule.action) {
      case 'create_campaign': {
        if (typeof config.campaignName !== 'string' || config.campaignName.length < 2) {
          throw new Error('AUTOMATION_CONFIG_INVALID');
        }
        const existing = await tx.crmCampaign.findFirst({ where: { name: config.campaignName, kind: config.campaignKind ?? 'EVENT', createdBy: rule.ownerUserId } });
        if (!existing) {
          await tx.crmCampaign.create({
            data: {
              name: config.campaignName, kind: config.campaignKind ?? 'EVENT', organizerId: rule.organizerId ?? null,
              segmentId: typeof config.segmentId === 'string' ? config.segmentId : null,
              templateId: typeof config.templateId === 'string' ? config.templateId : null,
              status: 'DRAFT', createdBy: rule.ownerUserId,
            },
          });
        }
        return;
      }
      case 'schedule_communication': {
        if (typeof config.campaignName !== 'string' || config.campaignName.length < 2) {
          throw new Error('AUTOMATION_CONFIG_INVALID');
        }
        const hours = typeof config.leadHours === 'number' && config.leadHours > 0 ? config.leadHours : 24;
        const scheduledAt = new Date(Date.now() + hours * 60 * 60 * 1000);
        const existing = await tx.crmCampaign.findFirst({ where: { name: config.campaignName, createdBy: rule.ownerUserId } });
        if (!existing) {
          await tx.crmCampaign.create({
            data: {
              name: config.campaignName,
              kind: config.campaignKind ?? 'EVENT',
              organizerId: rule.organizerId ?? null,
              segmentId: typeof config.segmentId === 'string' ? config.segmentId : null,
              templateId: typeof config.templateId === 'string' ? config.templateId : null,
              status: 'SCHEDULED', scheduledAt, createdBy: rule.ownerUserId,
            },
          });
        }
        return;
      }
      case 'update_segment': {
        if (config.segmentId) {
          const segment = await tx.crmSegment.findUnique({ where: { id: config.segmentId } });
          if (!segment) throw new Error('SEGMENT_NOT_FOUND');
          const members = await this.segmentMembers(tx, segment, 10_000);
          await tx.crmSegment.update({ where: { id: segment.id }, data: { memberCount: members.length } });
        }
        return;
      }
      case 'record_interaction': {
        const userId = payload?.userId ?? rule.ownerUserId;
        await tx.crmInteraction.create({
          data: {
            userId, organizerId: rule.organizerId ?? null, campaignId: null,
            automationRunId: payload?.runId ?? null, kind: 'automation_run', correlationId: correlation,
            payload: { automationRuleId: rule.id, action: rule.action } as Prisma.InputJsonValue,
          },
        });
        return;
      }
      case 'generate_report': {
        await tx.crmInteraction.create({
          data: {
            userId: rule.ownerUserId ?? null, organizerId: rule.organizerId ?? null, campaignId: null,
            automationRunId: payload?.runId ?? null, kind: 'report_generated', correlationId: correlation,
            payload: { automationRuleId: rule.id, action: rule.action, trigger: rule.trigger } as Prisma.InputJsonValue,
          },
        });
        return;
      }
      case 'send_email': {
        // Honesty preserved: the unconfigured provider means the send fails;
        // the run records the failure and never fabricates delivery.
        const kind = typeof config.campaignKind === 'string' && isCrmCampaignKind(config.campaignKind) ? config.campaignKind.toUpperCase() : 'EVENT';
        const name = typeof config.campaignName === 'string' && config.campaignName.length >= 2
          ? config.campaignName
          : `${rule.name} · envio automático`;
        const templateId = typeof config.templateId === 'string' ? config.templateId : null;
        const segmentId = typeof config.segmentId === 'string' ? config.segmentId : null;
        const campaign = await tx.crmCampaign.create({
          data: {
            name, kind, organizerId: rule.organizerId ?? null,
            segmentId, templateId, status: 'DRAFT', createdBy: rule.ownerUserId,
          },
        });
        await tx.crmCampaign.update({ where: { id: campaign.id }, data: { status: 'SENDING', startedAt: new Date() } });
        const result = await this.deliverCampaign(tx, campaign);
        if (result.failed === result.recipients && result.recipients > 0) {
          throw new Error('AUTOMATION_EMAIL_NOT_DELIVERED');
        }
        // Success with partial delivery is recorded in the run log.
        return;
      }
      default:
        throw new Error('AUTOMATION_ACTION_UNKNOWN');
    }
  }

  /**
   * Sweep published events for the event_near trigger window and enqueue the
   * corresponding automation runs. Idempotent via the run key, so repeat
   * sweeps never enqueue duplicate runs.
   */
  async sweepEventNear(limit = 50): Promise<Record<string, unknown>> {
    const now = new Date();
    const windowEnd = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);
    const rules = await this.database.withSystem((tx) => tx.crmAutomationRule.findMany({
      where: { enabled: true, trigger: 'event_near' }, select: { id: true, config: true },
    }));
    if (rules.length === 0) return { enabledRules: 0, scannedEvents: 0, enqueued: 0 };
    const events = await this.database.withSystem((tx) => tx.event.findMany({
      where: { status: 'PUBLISHED', startsAt: { gte: new Date(now.getTime() - 3_600_000), lte: windowEnd } },
      select: { id: true, startsAt: true, organizerId: true },
      orderBy: { startsAt: 'asc' },
      take: Math.min(limit, 200),
    }));
    for (const event of events) {
      await this.enqueueTrigger('event_near', {
        eventId: event.id, startsAt: event.startsAt.toISOString(),
        hoursUntilStart: Math.round((event.startsAt.getTime() - now.getTime()) / 3_600_000),
      }, correlationId(), null);
    }
    return { enabledRules: rules.length, scannedEvents: events.length, enqueued: events.length };
  }

  /* ---------- recovery ---------- */

  async sweepAbandonments(principal: Principal): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.admin.manage');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Abandonment sweeps are internal-only');
    return this.database.withSystem(async (tx) => {
      const now = new Date();
      const pending = await tx.order.findMany({
        where: { status: 'PENDING_PAYMENT', expiresAt: { lt: now } },
        select: { id: true, eventId: true, organizerId: true, buyerUserId: true, createdAt: true, expiresAt: true, campaignCode: true },
      });
      let recorded = 0;
      let skipped = 0;
      for (const order of pending) {
        const existing = await tx.crmCheckoutAbandonment.findUnique({ where: { orderId: order.id }, select: { id: true } });
        if (existing) { skipped += 1; continue; }
        await tx.crmCheckoutAbandonment.create({
          data: {
            eventId: order.eventId,
            organizerId: order.organizerId,
            orderId: order.id,
            buyerUserId: order.buyerUserId,
            campaignCode: order.campaignCode ?? null,
            startedAt: order.createdAt,
            abandonedAt: order.expiresAt,
            expiresAt: order.expiresAt,
          },
        });
        recorded += 1;
      }
      return { recorded, skipped, windowDays: 30 };
    });
  }

  async listAbandonments(principal: Principal, query: { organizerId?: string; limit: number }): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.buyers.read', query.organizerId);
    return this.database.withPrincipal(principal, async (tx) => {
      const where: Record<string, unknown> = {};
      if (!principal.isInternal) {
        if (principal.organizerIds.length > 0) {
          where.organizerId = query.organizerId ? query.organizerId : { in: principal.organizerIds };
          if (query.organizerId && !principal.organizerIds.includes(query.organizerId)) {
            notFound('NOT_FOUND', 'Organizer not found');
          }
        } else {
          where.buyerUserId = principal.id;
        }
      }
      const items = await tx.crmCheckoutAbandonment.findMany({
        where, orderBy: { abandonedAt: 'desc' }, take: Math.min(query.limit, 100),
        select: { id: true, eventId: true, organizerId: true, orderId: true, buyerUserId: true, campaignCode: true, abandonedAt: true, expiresAt: true, recoveredAt: true, recoveredOrderId: true },
      });
      const total = items.length;
      return {
        items: items.map((item: any) => ({
          ...item,
          abandonedAt: iso(item.abandonedAt),
          expiresAt: iso(item.expiresAt),
          recoveredAt: iso(item.recoveredAt),
        })),
        total,
      };
    });
  }

  async markRecovered(principal: Principal, id: string, input: unknown): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.buyers.read');
    const parsed = crmRecoverSchema.parse(input);
    const correlation = correlationId();
    return this.database.withPrincipal(principal, async (tx) => {
      const abandonment = await tx.crmCheckoutAbandonment.findUnique({ where: { id } });
      if (!abandonment) notFound('NOT_FOUND', 'Abandonment not found');
      if (!principal.isInternal && abandonment.buyerUserId !== principal.id) {
        forbidden('RECUPERACAO_OWNER_REQUIRED', 'Only the buyer who abandoned the checkout or internal operations may recover it');
      }
      if (abandonment.recoveredAt) {
        return { id, recovered: true, recoveredAt: iso(abandonment.recoveredAt), recoveredOrderId: abandonment.recoveredOrderId, alreadyRecovered: true };
      }
      const recoveredOrder = await tx.order.findUnique({ where: { id: parsed.recoveredOrderId }, select: { id: true, buyerUserId: true, eventId: true, status: true, totalAmount: true, paidAt: true } });
      if (!recoveredOrder) notFound('NOT_FOUND', 'Recovery order not found');
      if (recoveredOrder.buyerUserId !== abandonment.buyerUserId) {
        badRequest('RECOVERY_BUYER_MISMATCH', 'Recovery order must belong to the same buyer');
      }
      if (recoveredOrder.status !== 'PAID') {
        badRequest('RECOVERY_ORDER_NOT_PAID', 'Recovery order must be PAID to count as a recovery');
      }
      const updated = await tx.crmCheckoutAbandonment.update({
        where: { id },
        data: { recoveredAt: new Date(), recoveredOrderId: parsed.recoveredOrderId },
      });
      await tx.crmInteraction.create({
        data: {
          userId: abandonment.buyerUserId, organizerId: abandonment.organizerId, eventId: abandonment.eventId,
          campaignId: null, automationRunId: null, kind: 'checkout_recovered', correlationId: correlation,
          payload: { abandonmentId: id, recoveredOrderId: parsed.recoveredOrderId } as Prisma.InputJsonValue,
        },
      }).catch(() => {});
      await this.audit.record(tx, principal, {
        action: 'crm.checkout.recovered', entityType: 'crm_checkout_abandonment', entityId: id,
        organizerId: abandonment.organizerId, correlationId: correlation,
        after: { recoveredOrderId: parsed.recoveredOrderId, buyerUserId: abandonment.buyerUserId },
      });
      return { id, recovered: true, recoveredAt: iso(updated.recoveredAt), recoveredOrderId: updated.recoveredOrderId, alreadyRecovered: false };
    });
  }

  async recoveryEligibility(principal: Principal, query: { organizerId?: string; windowHours?: number }): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.buyers.read', query.organizerId);
    const windowHours = query.windowHours ?? 72;
    return this.database.withPrincipal(principal, async (tx) => {
      const whereBase: Record<string, unknown> = { recoveredAt: null };
      if (!principal.isInternal) {
        if (principal.organizerIds.length > 0) {
          whereBase.organizerId = query.organizerId ? query.organizerId : { in: principal.organizerIds };
          if (query.organizerId && !principal.organizerIds.includes(query.organizerId)) notFound('NOT_FOUND', 'Organizer not found');
        } else {
          whereBase.buyerUserId = principal.id;
        }
      }
      const windowStart = new Date(Date.now() - windowHours * 60 * 60 * 1000);
      whereBase.abandonedAt = { gte: windowStart };
      const items = await tx.crmCheckoutAbandonment.findMany({
        where: whereBase as any,
        orderBy: { abandonedAt: 'desc' },
        take: 100,
        select: { id: true, eventId: true, organizerId: true, orderId: true, buyerUserId: true, campaignCode: true, abandonedAt: true, expiresAt: true },
      });
      const userIds = [...new Set(items.map((item: any) => item.buyerUserId))];
      const users = userIds.length
        ? await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true, fullName: true } })
        : [];
      const userMap = new Map<string, { id: string; fullName: string; email: string }>(users.map((user: any) => [user.id, user]));
      const eligible = [] as Record<string, unknown>[];
      for (const item of items) {
        const user = userMap.get(item.buyerUserId);
        if (!user?.email) continue;
        const prefs = await tx.newsletterPreference.findFirst({ where: { userId: user.id }, select: { consent: true } });
        if (!prefs || prefs.consent === false) continue; // Not consented — do not contact.
        const suppression = await tx.crmSuppression.findFirst({
          where: { OR: [{ userId: user.id, contactType: 'USER' }, { email: user.email.toLowerCase(), contactType: 'EMAIL' }] },
          select: { id: true },
        });
        if (suppression) continue;
        const recentDelivery = await tx.crmCampaignDelivery.findFirst({
          where: { userId: user.id, createdAt: { gte: windowStart } },
          select: { id: true },
        });
        if (recentDelivery) continue; // Already contacted in the window — no repetition.
        eligible.push({
          abandonmentId: item.id,
          buyerUserId: item.buyerUserId,
          email: user.email,
          fullName: user.fullName,
          eventId: item.eventId,
          campaignCode: item.campaignCode,
          abandonedAt: iso(item.abandonedAt),
          expiresAt: iso(item.expiresAt),
        });
      }
      return { windowHours, items: eligible };
    });
  }

  async recoveryMetrics(principal: Principal, query: { organizerId?: string }): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.analytics.read', query.organizerId);
    return this.database.withPrincipal(principal, async (tx) => {
      const whereBase: Record<string, unknown> = {};
      if (!principal.isInternal) {
        if (principal.organizerIds.length > 0) {
          whereBase.organizerId = query.organizerId ? query.organizerId : { in: principal.organizerIds };
          if (query.organizerId && !principal.organizerIds.includes(query.organizerId)) notFound('NOT_FOUND', 'Organizer not found');
        } else {
          whereBase.buyerUserId = principal.id;
        }
      }
      const items = await tx.crmCheckoutAbandonment.findMany({ where: whereBase as any });
      const recoveredOrderIds = [...new Set(items.filter((item: any) => item.recoveredAt).map((item: any) => item.recoveredOrderId).filter(Boolean))];
      const recoveredOrders = recoveredOrderIds.length
        ? await tx.order.findMany({ where: { id: { in: recoveredOrderIds } }, select: { id: true, status: true, totalAmount: true } })
        : [];
      const orderMap = new Map(recoveredOrders.map((order: any) => [order.id, order]));
      const recovered = items.filter((item: any) => item.recoveredAt);
      const recoveredSpentCents = recovered
        .map((item: any) => orderMap.get(item.recoveredOrderId)?.status === 'PAID' ? Number(orderMap.get(item.recoveredOrderId)?.totalAmount ?? 0) : 0)
        .reduce((sum: number, cents: number) => sum + cents, 0);
      return {
        basis: 'observed',
        abandoned: items.length,
        recovered: recovered.length,
        recoveryRate: items.length === 0 ? 0 : Number(((recovered.length / items.length) * 100).toFixed(2)),
        recoveredRevenueCents: recoveredSpentCents,
        windowDays: 30,
      };
    });
  }

  /* ---------- analytics ---------- */

  async overview(principal: Principal, query: { windowDays: number; organizerId?: string }): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.analytics.read', query.organizerId);
    return this.database.withPrincipal(principal, async (tx) => {
      const now = new Date();
      const windowStart = new Date(now.getTime() - query.windowDays * 24 * 60 * 60 * 1000);
      if (query.organizerId && !principal.isInternal && !principal.organizerIds.includes(query.organizerId)) {
        notFound('NOT_FOUND', 'Organizer not found');
      }
      // Organizer scoping: for buyers, event scope = organizer's events.
      const events = await tx.event.findMany({
        where: principal.isInternal ? (query.organizerId ? { organizerId: query.organizerId } : {}) : { organizerId: { in: query.organizerId ? [query.organizerId] : principal.organizerIds } },
        select: { id: true, organizerId: true, startsAt: true, category: { select: { code: true, name: true } } },
      });
      const eventIds = events.map((event: any) => event.id);
      const [orders, visits, newsletterConsents, favorites] = await Promise.all([
        tx.order.findMany({ where: { organizerId: principal.isInternal ? (query.organizerId ? query.organizerId : { in: events.map((event: any) => event.organizerId) }) : { in: (query.organizerId ? [query.organizerId] : principal.organizerIds) }, createdAt: { gte: windowStart } }, select: { id: true, status: true, totalAmount: true, campaignCode: true, paidAt: true, buyerUserId: true } }),
        tx.marketingVisit.findMany({ where: { eventId: { in: eventIds }, createdAt: { gte: windowStart } }, select: { kind: true, utmSource: true, utmMedium: true, utmCampaign: true } }),
        tx.newsletterPreference.findMany({ where: { consent: true }, select: { userId: true } }),
        tx.marketplaceFavorite.findMany({ where: { eventId: { in: eventIds }, createdAt: { gte: windowStart } }, select: { userId: true } }),
      ]);
      const paidOrders = orders.filter((order: any) => order.status === 'PAID');
      const buyers = new Set(paidOrders.map((order: any) => order.buyerUserId));
      const repeatBuyers = new Set<string>();
      const orderCount = new Map<string, number>();
      for (const order of paidOrders) orderCount.set(order.buyerUserId, (orderCount.get(order.buyerUserId) ?? 0) + 1);
      for (const [userId, count] of orderCount) if (count >= 2) repeatBuyers.add(userId);
      const attributedOrders = paidOrders.filter((order: any) => order.campaignCode);
      const attributedRevenueCents = attributedOrders.reduce((sum: number, order: any) => sum + Number(order.totalAmount), 0);
      const recoveredItems = await tx.crmCheckoutAbandonment.findMany({
        where: {
          ...(principal.isInternal
            ? (query.organizerId ? { organizerId: query.organizerId } : {})
            : { organizerId: { in: query.organizerId ? [query.organizerId] : principal.organizerIds } }),
          recoveredAt: { not: null },
        },
        select: { recoveredOrderId: true },
      });
      const recoveredOrderIds = [...new Set(recoveredItems.map((item: any) => item.recoveredOrderId).filter(Boolean))];
      const recoveredOrders = recoveredOrderIds.length
        ? await tx.order.findMany({ where: { id: { in: recoveredOrderIds } }, select: { id: true, status: true, totalAmount: true } })
        : [];
      const recoveredRevenueCents = recoveredOrders
        .filter((order: any) => order.status === 'PAID')
        .reduce((sum: number, order: any) => sum + Number(order.totalAmount), 0);
      const visitsByKind = visits.reduce((acc: Record<string, number>, visit: any) => {
        acc[visit.kind] = (acc[visit.kind] ?? 0) + 1;
        return acc;
      }, {});
      const consentedBuyers = new Set(newsletterConsents.map((consent: any) => consent.userId).filter(Boolean));
      const conversionRate = paidOrders.length === 0 ? 0 : Number(((paidOrders.length / Math.max(orders.length, 1)) * 100).toFixed(2));
      return {
        scope: principal.isInternal ? 'global' : 'organizer',
        windowDays: query.windowDays,
        basis: 'observed',
        visitors: visits.length,
        visitsByKind,
        leadsConsented: consentedBuyers.size,
        buyers: buyers.size,
        repeatBuyers: repeatBuyers.size,
        conversionRate,
        revenueCents: paidOrders.reduce((sum: number, order: any) => sum + Number(order.totalAmount), 0),
        attributedRevenueCents,
        attributedOrders: attributedOrders.length,
        recoveredRevenueCents,
        recoveredCount: recoveredItems.length,
        totalFavorites: favorites.length,
      };
    });
  }

  async eventsEvolution(principal: Principal): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.analytics.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const where = principal.isInternal ? {} : { organizerId: { in: principal.organizerIds } };
      const events = await tx.event.findMany({
        where, orderBy: { startsAt: 'desc' }, take: 10,
        select: { id: true, title: true, slug: true, startsAt: true, category: { select: { code: true, name: true } }, venue: { select: { city: true, state: true } } },
      });
      const eventIds = events.map((event: any) => event.id);
      const [orders, visits] = await Promise.all([
        tx.order.findMany({ where: { eventId: { in: eventIds }, status: 'PAID' }, select: { eventId: true, totalAmount: true, paidAt: true } }),
        tx.marketingVisit.findMany({ where: { eventId: { in: eventIds }, kind: 'visit' }, select: { eventId: true, createdAt: true } }),
      ]);
      const items = events.map((event: any) => {
        const paid = orders.filter((order: any) => order.eventId === event.id);
        const visitCount = visits.filter((visit: any) => visit.eventId === event.id).length;
        return {
          eventId: event.id,
          title: event.title,
          slug: event.slug,
          startsAt: iso(event.startsAt),
          category: event.category,
          city: event.venue?.city ?? null,
          visits: visitCount,
          ordersPaid: paid.length,
          revenueCents: paid.reduce((sum: number, order: any) => sum + Number(order.totalAmount), 0),
        };
      }).sort((left: any, right: any) => right.visits - left.visits);
      return { items, basis: 'observed' };
    });
  }

  async categoriesEvolution(principal: Principal): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.analytics.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const where = principal.isInternal ? {} : { organizerId: { in: principal.organizerIds } };
      const events = await tx.event.findMany({ where, select: { id: true, category: { select: { code: true, name: true } } } });
      const eventIds = events.map((event: any) => event.id);
      const [orders, visits] = await Promise.all([
        tx.order.findMany({ where: { eventId: { in: eventIds }, status: 'PAID' }, select: { eventId: true, totalAmount: true } }),
        tx.marketingVisit.findMany({ where: { eventId: { in: eventIds }, kind: 'visit' }, select: { eventId: true } }),
      ]);
      const categories = new Map<string, { code: string; name: string; visits: number; ordersPaid: number; revenueCents: number }>();
      for (const event of events) {
        if (!event.category) continue;
        const code = event.category.code;
        const current = categories.get(code) ?? { code, name: event.category.name, visits: 0, ordersPaid: 0, revenueCents: 0 };
        current.visits += visits.filter((visit: any) => visit.eventId === event.id).length;
        const paid = orders.filter((order: any) => order.eventId === event.id);
        current.ordersPaid += paid.length;
        current.revenueCents += paid.reduce((sum: number, order: any) => sum + Number(order.totalAmount), 0);
        categories.set(code, current);
      }
      return { items: [...categories.values()].sort((left, right) => right.revenueCents - left.revenueCents).slice(0, 15), basis: 'observed' };
    });
  }

  async originAnalytics(principal: Principal, query: { windowDays: number }): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.analytics.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const windowStart = new Date(Date.now() - query.windowDays * 24 * 60 * 60 * 1000);
      const events = await tx.event.findMany({
        where: principal.isInternal ? {} : { organizerId: { in: principal.organizerIds } },
        select: { id: true },
      });
      const eventIds = events.map((event: any) => event.id);
      const visits = await tx.marketingVisit.findMany({
        where: { eventId: { in: eventIds }, createdAt: { gte: windowStart } },
        select: { utmSource: true, utmMedium: true, utmCampaign: true },
      });
      const bySource = new Map<string, number>();
      const byMedium = new Map<string, number>();
      const byCampaign = new Map<string, number>();
      for (const visit of visits) {
        const source = visit.utmSource ?? '(não catalogado)';
        const medium = visit.utmMedium ?? '(não catalogado)';
        const campaign = visit.utmCampaign ?? '(não catalogado)';
        bySource.set(source, (bySource.get(source) ?? 0) + 1);
        byMedium.set(medium, (byMedium.get(medium) ?? 0) + 1);
        byCampaign.set(campaign, (byCampaign.get(campaign) ?? 0) + 1);
      }
      const sorted = (map: Map<string, number>, limit: number) => [...map.entries()].sort((left, right) => right[1] - left[1]).slice(0, limit).map(([label, count]) => ({ label, visits: count }));
      return {
        windowDays: query.windowDays,
        basis: 'observed',
        bySource: sorted(bySource, 10),
        byMedium: sorted(byMedium, 10),
        byCampaign: sorted(byCampaign, 10),
      };
    });
  }

  async topCampaigns(principal: Principal, query: { windowDays: number }): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.analytics.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const windowStart = new Date(Date.now() - query.windowDays * 24 * 60 * 60 * 1000);
      const where = principal.isInternal ? {} : { organizerId: { in: principal.organizerIds } };
      const orders = await tx.order.findMany({
        where: { ...where, status: 'PAID', createdAt: { gte: windowStart } },
        select: { campaignCode: true, totalAmount: true },
      });
      const map = new Map<string, { campaignCode: string; ordersPaid: number; revenueCents: number }>();
      for (const order of orders) {
        if (!order.campaignCode) continue;
        const current = map.get(order.campaignCode) ?? { campaignCode: order.campaignCode, ordersPaid: 0, revenueCents: 0 };
        current.ordersPaid += 1;
        current.revenueCents += Number(order.totalAmount);
        map.set(order.campaignCode, current);
      }
      return { items: [...map.values()].sort((left, right) => right.revenueCents - left.revenueCents).slice(0, 10), basis: 'observed' };
    });
  }

  async reportsByOrganizer(principal: Principal): Promise<Record<string, unknown>> {
    this.authorization.assert(principal, 'crm.analytics.read');
    if (!principal.isInternal) forbidden('INTERNAL_ACCESS_REQUIRED', 'Organizer reports are internal-only');
    return this.database.withSystem(async (tx) => {
      const organizers = await tx.organizer.findMany({ where: { status: 'APPROVED' }, select: { id: true, tradeName: true, legalName: true } });
      const items = [] as Record<string, unknown>[];
      for (const organizer of organizers) {
        const events = await tx.event.findMany({ where: { organizerId: organizer.id }, select: { id: true } });
        const eventIds = events.map((event: any) => event.id);
        if (eventIds.length === 0) {
          items.push({ organizerId: organizer.id, name: organizer.tradeName ?? organizer.legalName, visits: 0, buyers: 0, paidOrders: 0, revenueCents: 0 });
          continue;
        }
        const [orders, visits] = await Promise.all([
          tx.order.findMany({ where: { eventId: { in: eventIds }, status: 'PAID' }, select: { buyerUserId: true, totalAmount: true } }),
          tx.marketingVisit.findMany({ where: { eventId: { in: eventIds }, kind: 'visit' }, select: { id: true } }),
        ]);
        const buyers = new Set(orders.map((order: any) => order.buyerUserId));
        items.push({
          organizerId: organizer.id,
          name: organizer.tradeName ?? organizer.legalName,
          visits: visits.length,
          buyers: buyers.size,
          paidOrders: orders.length,
          revenueCents: orders.reduce((sum: number, order: any) => sum + Number(order.totalAmount), 0),
        });
      }
      return { items, basis: 'observed' };
    });
  }

  /* ---------- exports ---------- */

  async exportBuyersCsv(principal: Principal, query: { organizerId?: string }): Promise<string> {
    this.authorization.assert(principal, 'crm.exports.read', query.organizerId);
    const correlation = correlationId();
    void correlation;
    return this.database.withPrincipal(principal, async (tx) => {
      // Scoped organizers may only export their own organizers; internal
      // operations export any organizer or the whole platform.
      if (query.organizerId && !principal.isInternal && !principal.organizerIds.includes(query.organizerId)) {
        notFound('NOT_FOUND', 'Organizer not found');
      }
      const events = await tx.event.findMany({
        where: principal.isInternal ? (query.organizerId ? { organizerId: query.organizerId } : {}) : { organizerId: query.organizerId ? query.organizerId : { in: principal.organizerIds } },
        select: { id: true },
      });
      const eventIds = events.map((event: any) => event.id);
      const orders = await tx.order.findMany({
        where: { eventId: { in: eventIds }, status: 'PAID' },
        select: { buyerUserId: true, totalAmount: true, paidAt: true, campaignCode: true },
      });
      const buyerIds = [...new Set(orders.map((order: any) => order.buyerUserId))];
      // Non-internal organizers receive a non-identifying export: no email,
      // no full name. Internal operations get the full identifying row.
      const users = buyerIds.length
        ? await tx.user.findMany({
          where: { id: { in: buyerIds } },
          select: principal.isInternal
            ? { id: true, fullName: true, email: true, status: true, createdAt: true }
            : { id: true, status: true, createdAt: true },
        })
        : [];
      const revenueByBuyer = new Map<string, number>();
      for (const order of orders) revenueByBuyer.set(order.buyerUserId, (revenueByBuyer.get(order.buyerUserId) ?? 0) + Number(order.totalAmount));
      const rows: string[][] = principal.isInternal
        ? [['user_id', 'full_name', 'email', 'status', 'paid_orders', 'spent_cents', 'campaign_codes', 'last_order_at']]
        : [['user_id', 'status', 'paid_orders', 'spent_cents', 'campaign_codes', 'last_order_at']];
      for (const user of users) {
        const userOrders = orders.filter((order: any) => order.buyerUserId === user.id);
        const campaigns = [...new Set(userOrders.map((order: any) => order.campaignCode).filter(Boolean))].join('|');
        const lastPaid = userOrders.map((order: any) => order.paidAt).filter(Boolean).sort((left: any, right: any) => right.getTime() - left.getTime())[0];
        rows.push(principal.isInternal
          ? [user.id, (user as any).fullName ?? '', (user as any).email ?? '', user.status ?? '', String(userOrders.length), String(revenueByBuyer.get(user.id) ?? 0), campaigns, lastPaid ? lastPaid.toISOString() : '']
          : [user.id, user.status ?? '', String(userOrders.length), String(revenueByBuyer.get(user.id) ?? 0), campaigns, lastPaid ? lastPaid.toISOString() : '']);
      }
      const body = rows.map((row) => row.map(csvEscape).join(';')).join('\r\n');
      return '\ufeffsep=;\r\n' + body;
    });
  }
}
