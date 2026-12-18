import { Prisma } from '@jp2/database';
import { iso, safeInteger } from '../common/domain';
import type { Principal } from '../identity/principal';

export const eventInclude = {
  category: true,
  venue: true,
  creator: { select: { id: true, fullName: true } },
  lastModifier: { select: { id: true, fullName: true } },
  submitter: { select: { id: true, fullName: true } },
  approver: { select: { id: true, fullName: true } },
  publisher: { select: { id: true, fullName: true } },
  sectors: {
    orderBy: { sortOrder: 'asc' },
    include: {
      inventory: true,
      ticketTypes: { include: { batches: { include: { inventory: true } } } },
    },
  },
} satisfies Prisma.EventInclude;

export type EventWithDetails = Prisma.EventGetPayload<{ include: typeof eventInclude }>;

export const publicEventSelect = {
  id: true, title: true, slug: true, description: true, ageRating: true,
  startsAt: true, endsAt: true, salesStartsAt: true, salesEndsAt: true,
  timezone: true, currencyCode: true, isFictitious: true,
  category: { select: { code: true, name: true } },
  venue: { select: { name: true, city: true, state: true, countryCode: true, timezone: true } },
} satisfies Prisma.EventSelect;

export type PublicEventDetails = Prisma.EventGetPayload<{ select: typeof publicEventSelect }>;

function person(value: { id: string; fullName: string } | null) {
  return value ? { id: value.id, fullName: value.fullName } : null;
}

export function presentEvent(event: EventWithDetails, principal: Principal): Record<string, unknown> {
  const internal = principal.isInternal;
  return {
    id: event.id, organizerId: event.organizerId,
    category: { id: event.category.id, code: event.category.code, name: event.category.name },
    venue: {
      id: event.venue.id, name: event.venue.name, city: event.venue.city, state: event.venue.state,
      countryCode: event.venue.countryCode, timezone: event.venue.timezone,
      capacityTotal: event.venue.capacityTotal,
    },
    currencyCode: event.currencyCode, title: event.title, slug: event.slug,
    description: event.description, ageRating: event.ageRating,
    startsAt: iso(event.startsAt), endsAt: iso(event.endsAt),
    salesStartsAt: iso(event.salesStartsAt), salesEndsAt: iso(event.salesEndsAt),
    timezone: event.timezone, status: event.status, revision: event.revision,
    approvedRevision: event.approvedRevision, version: event.version, isFictitious: event.isFictitious,
    createdBy: person(event.creator), lastModifiedBy: person(event.lastModifier),
    submittedBy: person(event.submitter), approvedBy: person(event.approver), publishedBy: person(event.publisher),
    approvedAt: iso(event.approvedAt), publishedAt: iso(event.publishedAt),
    ...(internal ? { rejectionReason: event.rejectionReason } : {}),
    sectors: event.sectors.map((sector) => ({
      id: sector.id, name: sector.name, description: sector.description,
      sortOrder: sector.sortOrder, status: sector.status, version: sector.version,
      inventory: sector.inventory ? {
        capacity: sector.inventory.capacity,
        reservedQuantity: sector.inventory.reservedQuantity,
        soldQuantity: sector.inventory.soldQuantity,
      } : null,
      ticketTypes: sector.ticketTypes.map((type) => ({
        id: type.id, name: type.name, description: type.description,
        basePriceCents: safeInteger(type.basePriceAmount), status: type.status,
        minQuantityPerOrder: type.minQuantityPerOrder, maxQuantityPerOrder: type.maxQuantityPerOrder,
        transferable: type.transferable,
        batches: type.batches.map((batch) => ({
          id: batch.id, name: batch.name, priceCents: safeInteger(batch.priceAmount),
          currencyCode: batch.currencyCode, salesStartsAt: iso(batch.salesStartsAt), salesEndsAt: iso(batch.salesEndsAt),
          status: batch.status,
          inventory: batch.inventory ? {
            totalQuantity: batch.inventory.totalQuantity,
            reservedQuantity: batch.inventory.reservedQuantity,
            soldQuantity: batch.inventory.soldQuantity,
          } : null,
        })),
      })),
    })),
    createdAt: iso(event.createdAt), updatedAt: iso(event.updatedAt),
  };
}

export function presentPublicEvent(event: PublicEventDetails): Record<string, unknown> {
  return {
    id: event.id, title: event.title, slug: event.slug, description: event.description,
    ageRating: event.ageRating, startsAt: iso(event.startsAt), endsAt: iso(event.endsAt),
    salesStartsAt: iso(event.salesStartsAt), salesEndsAt: iso(event.salesEndsAt),
    timezone: event.timezone, currencyCode: event.currencyCode,
    category: { code: event.category.code, name: event.category.name },
    venue: {
      name: event.venue.name, city: event.venue.city, state: event.venue.state,
      countryCode: event.venue.countryCode, timezone: event.venue.timezone,
    },
    isFictitious: event.isFictitious,
  };
}
