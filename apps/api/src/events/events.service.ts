import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import type {
  CreateEventInput, EventBatchPriceUpdateInput, EventDecisionInput, EventSuspendInput, PublicEventListQuery, UpdateEventInput,
} from '@jp2/contracts';
import { Prisma } from '@jp2/database';
import { AuditService } from '../audit/audit.service';
import { CrmService } from '../crm/crm.service';
import { assertFictitiousWorkflow, conflict, forbidden, notFound, safeInteger, unprocessable } from '../common/domain';
import type { RequestContext } from '../common/request-context';
import { DatabaseService } from '../database/database.service';
import { DocumentPolicyService } from '../documents/document-policy.service';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { AuthorizationService } from '../identity/authorization.service';
import type { Principal } from '../identity/principal';
import {
  eventInclude, presentEvent, presentPublicCheckoutEvent, presentPublicEvent,
  publicCheckoutEventSelect, publicEventSelect, type EventWithDetails,
} from './event.presenter';

interface MutationOptions {
  id: string;
  key: string;
  action: string;
  permission: string;
  request: unknown;
  allowOrganizer?: boolean;
}

@Injectable()
export class EventsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly documentPolicy: DocumentPolicyService,
    private readonly crm: CrmService,
  ) {}

  async create(context: RequestContext, input: CreateEventInput, key: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    return this.audit.captureDenial(principal, {
      action: 'events.create', entityType: 'event', correlationId: context.correlationId,
    }, async () => {
      this.authorization.assert(principal, 'events.create', input.organizerId);
      assertFictitiousWorkflow();
      this.assertUniqueConfiguration(input);
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'events.create', key, organizerId: input.organizerId, request: input,
          operation: async () => {
            const organizer = await tx.organizer.findUnique({ where: { id: input.organizerId } });
            if (!organizer) notFound();
            if (organizer.status !== 'APPROVED') unprocessable('ORGANIZER_NOT_APPROVED', 'Organizer must be approved before creating events');
            const category = await tx.eventCategory.findFirst({ where: { code: input.categoryCode, active: true } });
            if (!category) unprocessable('CATEGORY_INVALID', 'Event category is invalid or inactive');
            const venue = await tx.venue.create({ data: {
              organizerId: input.organizerId, name: input.venue.name,
              addressSnapshot: jsonSnapshot(input.venue.addressSnapshot), city: input.venue.city, state: input.venue.state,
              countryCode: input.venue.countryCode, capacityTotal: input.venue.capacityTotal ?? null,
              timezone: input.venue.timezone, createdBy: principal.id,
            } });
            let eventId: string;
            try {
              const event = await tx.event.create({ data: {
                organizerId: input.organizerId, categoryId: category.id, venueId: venue.id,
                currencyCode: input.currencyCode, title: input.title,
                slug: input.slug ?? `${slugify(input.title)}-${randomUUID().slice(0, 8)}`,
                description: input.description ?? null, ageRating: input.ageRating ?? null,
                startsAt: new Date(input.startsAt), endsAt: input.endsAt ? new Date(input.endsAt) : null,
                salesStartsAt: new Date(input.salesStartsAt),
                salesEndsAt: input.salesEndsAt ? new Date(input.salesEndsAt) : null,
                timezone: input.timezone, status: 'DRAFT', revision: 1,
                createdBy: principal.id, lastModifiedBy: principal.id, isFictitious: true,
              } });
              eventId = event.id;
            } catch (error) {
              if (this.errorCode(error) === 'P2002') conflict('EVENT_SLUG_EXISTS', 'Event slug already exists');
              throw error;
            }
            for (const sectorInput of input.sectors) {
              const sector = await tx.sector.create({ data: {
                eventId, organizerId: input.organizerId, name: sectorInput.name,
                description: sectorInput.description ?? null, sortOrder: sectorInput.sortOrder,
              } });
              await tx.sectorInventory.create({ data: {
                sectorId: sector.id, eventId, organizerId: input.organizerId, capacity: sectorInput.capacity,
              } });
              for (const typeInput of sectorInput.ticketTypes) {
                const type = await tx.ticketType.create({ data: {
                  eventId, organizerId: input.organizerId, sectorId: sector.id, name: typeInput.name,
                  description: typeInput.description ?? null, basePriceAmount: BigInt(typeInput.basePriceCents),
                  status: 'ACTIVE', minQuantityPerOrder: typeInput.minQuantityPerOrder,
                  maxQuantityPerOrder: typeInput.maxQuantityPerOrder ?? null, transferable: typeInput.transferable,
                } });
                for (const batchInput of typeInput.batches) {
                  const batch = await tx.ticketBatch.create({ data: {
                    ticketTypeId: type.id, eventId, organizerId: input.organizerId, sectorId: sector.id,
                    name: batchInput.name, priceAmount: BigInt(batchInput.priceCents), currencyCode: input.currencyCode,
                    salesStartsAt: new Date(batchInput.salesStartsAt),
                    salesEndsAt: batchInput.salesEndsAt ? new Date(batchInput.salesEndsAt) : null, status: 'ACTIVE',
                  } });
                  await tx.ticketInventory.create({ data: {
                    ticketBatchId: batch.id, eventId, organizerId: input.organizerId,
                    sectorId: sector.id, totalQuantity: batchInput.totalQuantity,
                  } });
                }
              }
            }
            const current = await this.load(tx, eventId);
            const body = presentEvent(current, principal);
            await tx.eventRevision.create({ data: {
              eventId, organizerId: input.organizerId, revision: 1,
              snapshot: jsonSnapshot(body), createdBy: principal.id,
            } });
            await this.audit.record(tx, principal, {
              action: 'events.created', entityType: 'event', entityId: eventId,
              organizerId: input.organizerId, after: body, correlationId: context.correlationId,
            });
            return { status: HttpStatus.CREATED, body };
          },
        });
        return result.body;
      });
    });
  }

  async get(context: RequestContext, id: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'events.read.internal');
    return this.database.withPrincipal(principal, async (tx) => {
      const event = await this.load(tx, id);
      this.authorization.assert(principal, 'events.read.internal', event.organizerId);
      return presentEvent(event, principal);
    });
  }

  async list(context: RequestContext, query: {
    cursor?: string | undefined; limit: number; organizerId?: string | undefined; status?: string | undefined;
  }): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'events.read.internal');
    const scope = this.authorization.organizerScope(principal, 'events.read.internal');
    if (scope && query.organizerId && !scope.includes(query.organizerId)) notFound();
    if (scope?.length === 0) return { items: [], nextCursor: null };
    return this.database.withPrincipal(principal, async (tx) => {
      const events = await tx.event.findMany({
        where: {
          ...(scope ? { organizerId: { in: query.organizerId ? [query.organizerId] : scope } } : {}),
          ...(query.organizerId && !scope ? { organizerId: query.organizerId } : {}),
          ...(query.status ? { status: query.status } : {}),
        },
        include: eventInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      }) as EventWithDetails[];
      const page = events.slice(0, query.limit);
      return {
        items: page.map((event) => presentEvent(event, principal)),
        nextCursor: events.length > query.limit ? page[page.length - 1]?.id ?? null : null,
      };
    });
  }

  async update(context: RequestContext, id: string, input: UpdateEventInput, key: string): Promise<Record<string, unknown>> {
    return this.mutateExisting(context, {
      id, key, action: 'events.update', permission: 'events.update.configuration', request: { id, ...input }, allowOrganizer: true,
    }, async (tx, event, principal) => {
      if (!['DRAFT', 'SUSPENDED'].includes(event.status)) conflict('EVENT_LOCKED', 'Suspend the event before editing this version');
      this.assertDecisionVersion(event, input.version, event.revision);
      const startsAt = input.startsAt ? new Date(input.startsAt) : event.startsAt;
      const endsAt = input.endsAt === null ? null : input.endsAt ? new Date(input.endsAt) : event.endsAt;
      const salesStartsAt = input.salesStartsAt ? new Date(input.salesStartsAt) : event.salesStartsAt;
      const salesEndsAt = input.salesEndsAt === null ? null : input.salesEndsAt ? new Date(input.salesEndsAt) : event.salesEndsAt;
      if (endsAt && endsAt <= startsAt) unprocessable('SCHEDULE_INVALID', 'endsAt must be after startsAt');
      if (salesEndsAt && salesEndsAt <= salesStartsAt) unprocessable('SCHEDULE_INVALID', 'salesEndsAt must be after salesStartsAt');
      const data: Prisma.EventUncheckedUpdateManyInput = {
        lastModifiedBy: principal.id, revision: { increment: 1 }, approvedRevision: null,
        approvedBy: null, approvedAt: null, rejectionReason: null, version: { increment: 1 },
      };
      if (input.title !== undefined) data.title = input.title;
      if (input.description !== undefined) data.description = input.description;
      if (input.ageRating !== undefined) data.ageRating = input.ageRating;
      if (input.startsAt !== undefined) data.startsAt = new Date(input.startsAt);
      if (input.endsAt !== undefined) data.endsAt = input.endsAt ? new Date(input.endsAt) : null;
      if (input.salesStartsAt !== undefined) data.salesStartsAt = new Date(input.salesStartsAt);
      if (input.salesEndsAt !== undefined) data.salesEndsAt = input.salesEndsAt ? new Date(input.salesEndsAt) : null;
      const updated = await tx.event.updateMany({ where: { id, version: input.version }, data });
      if (updated.count !== 1) conflict('VERSION_CONFLICT', 'Event changed concurrently');
      const current = await this.load(tx, id);
      const body = presentEvent(current, principal);
      await tx.eventRevision.create({ data: {
        eventId: id, organizerId: event.organizerId, revision: current.revision,
        snapshot: jsonSnapshot(body), createdBy: principal.id,
      } });
      return body;
    });
  }

  async submit(context: RequestContext, id: string, input: EventDecisionInput, key: string): Promise<Record<string, unknown>> {
    return this.mutateExisting(context, {
      id, key, action: 'events.submit', permission: 'events.submit', request: { id, ...input }, allowOrganizer: true,
    }, async (tx, event, principal) => {
      if (!['DRAFT', 'SUSPENDED'].includes(event.status)) conflict('INVALID_EVENT_STATE', 'Only DRAFT or SUSPENDED events can be submitted');
      this.assertDecisionVersion(event, input.version, input.revision);
      this.assertConfiguration(event);
      await this.documentPolicy.assertOrganizerRequirements(tx, event.organizerId);
      await this.documentPolicy.assertEventRequirements(tx, event, principal.id);
      const updated = await tx.event.updateMany({ where: { id, version: input.version }, data: {
        status: 'PENDING_APPROVAL', submittedBy: principal.id, rejectionReason: null, version: { increment: 1 },
      } });
      if (updated.count !== 1) conflict('VERSION_CONFLICT', 'Event changed concurrently');
      return this.present(tx, id, principal);
    });
  }

  async approve(context: RequestContext, id: string, input: EventDecisionInput, key: string): Promise<Record<string, unknown>> {
    return this.mutateExisting(context, {
      id, key, action: 'events.approve', permission: 'events.approve', request: { id, ...input },
    }, async (tx, event, principal) => {
      if (event.status !== 'PENDING_APPROVAL') conflict('INVALID_EVENT_STATE', 'Event is not pending approval');
      this.assertDecisionVersion(event, input.version, input.revision);
      this.assertIndependentApprover(event, principal);
      await this.documentPolicy.assertOrganizerRequirements(tx, event.organizerId);
      await this.documentPolicy.assertEventRequirements(tx, event, principal.id);
      const updated = await tx.event.updateMany({ where: { id, version: input.version }, data: {
        status: 'APPROVED', approvedRevision: event.revision, approvedBy: principal.id,
        approvedAt: new Date(), rejectionReason: null, version: { increment: 1 },
      } });
      if (updated.count !== 1) conflict('VERSION_CONFLICT', 'Event changed concurrently');
      return this.present(tx, id, principal);
    });
  }

  async reject(context: RequestContext, id: string, input: EventDecisionInput, key: string): Promise<Record<string, unknown>> {
    const note = input.note;
    if (!note) unprocessable('REJECTION_REASON_REQUIRED', 'A rejection reason is required');
    return this.mutateExisting(context, {
      id, key, action: 'events.reject', permission: 'events.approve', request: { id, ...input },
    }, async (tx, event, principal) => {
      if (event.status !== 'PENDING_APPROVAL') conflict('INVALID_EVENT_STATE', 'Event is not pending approval');
      this.assertDecisionVersion(event, input.version, input.revision);
      this.assertIndependentApprover(event, principal);
      const updated = await tx.event.updateMany({ where: { id, version: input.version }, data: {
        status: 'DRAFT', rejectionReason: note, approvedRevision: null,
        approvedBy: null, approvedAt: null, version: { increment: 1 },
      } });
      if (updated.count !== 1) conflict('VERSION_CONFLICT', 'Event changed concurrently');
      return this.present(tx, id, principal);
    });
  }

  async publish(context: RequestContext, id: string, input: EventDecisionInput, key: string): Promise<Record<string, unknown>> {
    return this.mutateExisting(context, {
      id, key, action: 'events.publish', permission: 'events.publish', request: { id, ...input }, allowOrganizer: true,
    }, async (tx, event, principal) => {
      // Organizer self-service: the organizer publishes their own DRAFT/SUSPENDED event
      // without an internal approval step. The internal flow keeps the APPROVED gate.
      const isOrganizerSelf = !principal.isInternal
        && principal.profileTypes.includes('ORGANIZER');
      const selfApproveDraft = isOrganizerSelf
        && ['DRAFT', 'SUSPENDED'].includes(event.status);
      if (!selfApproveDraft && !['APPROVED', 'SUSPENDED'].includes(event.status)) {
        conflict('INVALID_EVENT_STATE', 'Event is not approved for publication');
      }
      this.assertDecisionVersion(event, input.version, input.revision);
      if (!selfApproveDraft && event.approvedRevision !== event.revision) conflict('APPROVAL_REQUIRED', 'The current revision is not approved');
      if (selfApproveDraft) {
        // Organizer self-service publication records the organizer as the revision
        // approver; the SoD rule applies exactly as in the internal approval path.
        this.assertIndependentApprover(event, principal);
      }
      const organizer = await tx.organizer.findUnique({ where: { id: event.organizerId } });
      if (!organizer || organizer.status !== 'APPROVED') unprocessable('ORGANIZER_NOT_APPROVED', 'Organizer is not approved');
      const now = new Date();
      const contract = await tx.organizerContract.findFirst({ where: {
        organizerId: event.organizerId, status: 'ACTIVE', validFrom: { lte: now },
        OR: [{ validUntil: null }, { validUntil: { gt: now } }],
      }, orderBy: { version: 'desc' } });
      if (!contract) unprocessable('CONTRACT_REQUIRED', 'An active contract is required for publication');
      await this.documentPolicy.assertOrganizerRequirements(tx, event.organizerId);
      await this.documentPolicy.assertEventRequirements(tx, event, principal.id);
      const updated = await tx.event.updateMany({ where: { id, version: input.version }, data: {
        status: 'PUBLISHED', publishedBy: principal.id, publishedAt: now, version: { increment: 1 },
        ...(selfApproveDraft
          ? { approvedRevision: event.revision, approvedBy: principal.id, approvedAt: now }
          : {}),
      } });
      if (updated.count !== 1) conflict('VERSION_CONFLICT', 'Event changed concurrently');
      return this.present(tx, id, principal);
    }).then(async (result) => {
      await this.crm.enqueueTrigger('new_event_published', { eventId: id, organizerId: typeof result.organizerId === 'string' ? result.organizerId : null }, context.correlationId, context.principal.id);
      await this.enqueueBatchesAvailable(id, context.correlationId, context.principal.id);
      return result;
    });
  }

  async suspend(context: RequestContext, id: string, input: EventSuspendInput, key: string): Promise<Record<string, unknown>> {
    return this.mutateExisting(context, {
      id, key, action: 'events.suspend', permission: 'events.suspend', request: { id, ...input }, allowOrganizer: true,
    }, async (tx, event, principal) => {
      if (!['APPROVED', 'PUBLISHED'].includes(event.status)) conflict('INVALID_EVENT_STATE', 'Only approved or published events can be suspended');
      if (event.version !== input.version) conflict('VERSION_CONFLICT', 'The supplied version is stale');
      const updated = await tx.event.updateMany({ where: { id, version: input.version }, data: {
        status: 'SUSPENDED', version: { increment: 1 },
      } });
      if (updated.count !== 1) conflict('VERSION_CONFLICT', 'Event changed concurrently');
      return this.present(tx, id, principal);
    });
  }

  /**
   * Fires new_batch_available after publication: the batches become sellable
   * at publication time and later batch availability is not a mutation.
   */
  private async enqueueBatchesAvailable(eventId: string, correlation: string, actor: string | null): Promise<void> {
    try {
      const batchIds = await this.database.withSystem(async (tx) => {
        const batches = await tx.ticketBatch.findMany({ where: { eventId }, select: { id: true } });
        return batches.map((batch) => batch.id);
      });
      await this.crm.enqueueTrigger('new_batch_available', { eventId, batchIds }, correlation, actor);
    } catch {
      // The new_batch_available run is best-effort; the publish flow must not fail.
    }
  }

  /**
   * Change a batch's price on a DRAFT/SUSPENDED event. Also fires the
   * price_change CRM trigger — automations react to price changes without
   * re-implementing the commerce flows here.
   */
  async updateBatchPrice(context: RequestContext, eventId: string, batchId: string, input: EventBatchPriceUpdateInput, key: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    return this.audit.captureDenial(principal, {
      action: 'events.batch_price.update', entityType: 'ticket_batch', entityId: batchId, correlationId: context.correlationId,
    }, async () => {
      this.authorization.assert(principal, 'events.update.configuration');
      const body = await this.database.withPrincipal(principal, async (tx) => {
        const event = await this.load(tx, eventId);
        this.authorization.assert(principal, 'events.update.configuration', event.organizerId);
        if (!['DRAFT', 'SUSPENDED'].includes(event.status)) conflict('EVENT_LOCKED', 'Suspend the event before editing its batch price');
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'events.batch_price.update', key,
          organizerId: event.organizerId, request: { eventId, batchId, ...input },
          operation: async () => {
            const batch = await tx.ticketBatch.findUnique({ where: { id: batchId } });
            if (!batch || batch.eventId !== eventId) notFound();
            const previousPriceCents = safeInteger(batch.priceAmount);
            if (previousPriceCents === input.priceCents) {
              return { status: HttpStatus.OK, body: { eventId, batchId, previousPriceCents, priceCents: previousPriceCents, currencyCode: batch.currencyCode, changed: false } };
            }
            const updated = await tx.ticketBatch.update({ where: { id: batch.id }, data: { priceAmount: BigInt(input.priceCents) } });
            await this.audit.record(tx, principal, {
              action: 'events.batch_price.updated', entityType: 'ticket_batch', entityId: batch.id,
              organizerId: event.organizerId,
              before: { priceCents: previousPriceCents, currencyCode: batch.currencyCode },
              after: { priceCents: input.priceCents, currencyCode: updated.currencyCode },
              correlationId: context.correlationId,
            });
            return {
              status: HttpStatus.OK,
              body: { eventId, batchId: batch.id, previousPriceCents, priceCents: input.priceCents, currencyCode: updated.currencyCode, changed: true },
            };
          },
        });
        return result.body as Record<string, unknown>;
      });
      // Fire after the transaction commits — keyed on the event and batch.
      if (body.changed === true) {
        const event = await this.database.withSystem((tx) => tx.event.findUnique({ where: { id: eventId }, select: { organizerId: true } }));
        await this.crm.enqueueTrigger('price_change', {
          eventId: eventId, organizerId: event?.organizerId ?? null, batchId: batchId,
          priceCents: input.priceCents, previousPriceCents: body.previousPriceCents as number,
        }, context.correlationId, principal.id);
      }
      return body;
    });
  }

  async publicList(query: PublicEventListQuery): Promise<Record<string, unknown>> {
    return this.database.withAnonymous(async (tx) => {
      const where: Prisma.EventWhereInput = { status: 'PUBLISHED' };
      if (query.q) {
        const term = query.q;
        where.OR = [
          { title: { contains: term, mode: 'insensitive' } },
          { description: { contains: term, mode: 'insensitive' } },
          { category: { is: { name: { contains: term, mode: 'insensitive' } } } },
          { venue: { is: { name: { contains: term, mode: 'insensitive' } } } },
          { venue: { is: { city: { contains: term, mode: 'insensitive' } } } },
        ];
      }
      if (query.categoryCode) where.category = { is: { code: query.categoryCode.toUpperCase() } };
      if (query.state) where.venue = { is: { state: { equals: query.state, mode: 'insensitive' } } };
      if (query.startsAfter || query.startsBefore) {
        const startsAt: Prisma.DateTimeFilter = {};
        if (query.startsAfter) startsAt.gte = new Date(query.startsAfter);
        if (query.startsBefore) startsAt.lte = new Date(query.startsBefore);
        where.startsAt = startsAt;
      }
      const events = (await tx.event.findMany({
        where, select: publicEventSelect,
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      })) as Prisma.EventGetPayload<{ select: typeof publicEventSelect }>[];
      const page = events.slice(0, query.limit);
      const categories = await tx.eventCategory.findMany({
        where: { active: true, events: { some: { status: 'PUBLISHED' } } },
        select: { code: true, name: true },
        orderBy: { name: 'asc' },
      });
      return {
        items: page.map((event) => presentPublicEvent(event)),
        nextCursor: events.length > query.limit ? page[page.length - 1]?.id ?? null : null,
        categories,
      };
    });
  }

  async publicGet(slug: string): Promise<Record<string, unknown>> {
    return this.database.withAnonymous(async (tx) => {
      const event = await tx.event.findFirst({
        where: { slug, status: 'PUBLISHED' }, select: publicEventSelect,
      });
      if (!event) notFound();
      return presentPublicEvent(event);
    });
  }

  async publicCheckoutGet(slug: string): Promise<Record<string, unknown>> {
    return this.database.withAnonymous(async (tx) => {
      const event = await tx.event.findFirst({
        where: { slug, status: 'PUBLISHED' }, select: publicCheckoutEventSelect,
      });
      if (!event) notFound();
      return presentPublicCheckoutEvent(event);
    });
  }

  private async mutateExisting(
    context: RequestContext,
    options: MutationOptions,
    operation: (tx: Prisma.TransactionClient, event: EventWithDetails, principal: Principal) => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    const { principal } = context;
    return this.audit.captureDenial(principal, {
      action: options.action, entityType: 'event', entityId: options.id, correlationId: context.correlationId,
    }, async () => {
      if (!options.allowOrganizer) this.authorization.assertInternal(principal);
      this.authorization.assert(principal, options.permission);
      assertFictitiousWorkflow();
      return this.database.withPrincipal(principal, async (tx) => {
        const event = await this.load(tx, options.id);
        this.authorization.assert(principal, options.permission, event.organizerId);
        const result = await this.idempotency.run({
          tx, principal, endpoint: options.action, key: options.key,
          organizerId: event.organizerId, request: options.request,
          operation: async () => {
            const body = await operation(tx, event, principal);
            await this.audit.record(tx, principal, {
              action: `${options.action}.succeeded`, entityType: 'event', entityId: options.id,
              organizerId: event.organizerId, before: presentEvent(event, principal), after: body,
              correlationId: context.correlationId,
            });
            return { status: HttpStatus.OK, body };
          },
        });
        return result.body;
      });
    });
  }

  private async load(tx: Prisma.TransactionClient, id: string): Promise<EventWithDetails> {
    const event = await tx.event.findUnique({ where: { id }, include: eventInclude }) as EventWithDetails | null;
    if (!event) notFound();
    return event;
  }

  private async present(tx: Prisma.TransactionClient, id: string, principal: Principal): Promise<Record<string, unknown>> {
    return presentEvent(await this.load(tx, id), principal);
  }

  private assertDecisionVersion(event: EventWithDetails, version: number, revision: number): void {
    if (event.version !== version || event.revision !== revision) conflict('VERSION_CONFLICT', 'The supplied event version or revision is stale');
  }

  private assertIndependentApprover(event: EventWithDetails, principal: Principal): void {
    if (event.createdBy === principal.id || event.lastModifiedBy === principal.id) {
      forbidden('SELF_APPROVAL_DENIED', 'Creator or last editor cannot approve this revision');
    }
  }

  private assertConfiguration(event: EventWithDetails): void {
    if (!event.sectors.length) unprocessable('CONFIGURATION_INVALID', 'At least one sector is required');
    for (const sector of event.sectors) {
      if (!sector.inventory || sector.inventory.capacity <= 0 || !sector.ticketTypes.length) {
        unprocessable('CONFIGURATION_INVALID', 'Every sector needs capacity and at least one ticket type');
      }
      for (const type of sector.ticketTypes) {
        if (type.status !== 'ACTIVE' || !type.batches.length) unprocessable('CONFIGURATION_INVALID', 'Ticket types and batches must be active');
        for (const batch of type.batches) {
          if (batch.status !== 'ACTIVE' || !batch.inventory || batch.inventory.totalQuantity <= 0) {
            unprocessable('CONFIGURATION_INVALID', 'Every batch needs active status and positive inventory');
          }
        }
      }
    }
  }

  private assertUniqueConfiguration(input: CreateEventInput): void {
    if (new Set(input.sectors.map((sector) => sector.name)).size !== input.sectors.length) {
      unprocessable('DUPLICATE_NAME', 'Sector names must be unique within the event');
    }
    for (const sector of input.sectors) {
      if (new Set(sector.ticketTypes.map((type) => type.name)).size !== sector.ticketTypes.length) {
        unprocessable('DUPLICATE_NAME', 'Ticket type names must be unique within a sector');
      }
      for (const type of sector.ticketTypes) {
        if (new Set(type.batches.map((batch) => batch.name)).size !== type.batches.length) {
          unprocessable('DUPLICATE_NAME', 'Batch names must be unique within a ticket type');
        }
      }
    }
  }

  private errorCode(error: unknown): string | null {
    return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : null;
  }
}

function slugify(value: string): string {
  const slug = value.normalize('NFKD').replace(/[\u0300-\u036f]/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 100);
  return slug || 'evento';
}

function jsonSnapshot(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}
