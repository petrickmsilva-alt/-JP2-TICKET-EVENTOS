import { z } from 'zod';

const dateTime = z.string().datetime({ offset: true });
const money = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const quantity = z.number().int().positive().max(10_000_000);

export const createBatchSchema = z.object({
  name: z.string().trim().min(1).max(120),
  priceCents: money,
  totalQuantity: quantity,
  salesStartsAt: dateTime,
  salesEndsAt: dateTime.optional(),
}).strict().refine((value) => !value.salesEndsAt || new Date(value.salesEndsAt) > new Date(value.salesStartsAt), {
  message: 'salesEndsAt must be after salesStartsAt', path: ['salesEndsAt'],
});

export const createTicketTypeSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2_000).optional(),
  basePriceCents: money,
  minQuantityPerOrder: quantity.default(1),
  maxQuantityPerOrder: quantity.optional(),
  transferable: z.boolean().default(false),
  batches: z.array(createBatchSchema).min(1).max(100),
}).strict().refine((value) => !value.maxQuantityPerOrder || value.maxQuantityPerOrder >= value.minQuantityPerOrder, {
  message: 'maxQuantityPerOrder must be at least minQuantityPerOrder', path: ['maxQuantityPerOrder'],
});

export const createSectorSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2_000).optional(),
  capacity: quantity,
  sortOrder: z.number().int().nonnegative().default(0),
  ticketTypes: z.array(createTicketTypeSchema).min(1).max(100),
}).strict();

export const createEventSchema = z.object({
  organizerId: z.string().uuid(),
  categoryCode: z.string().trim().min(2).max(80),
  title: z.string().trim().min(2).max(180),
  description: z.string().trim().max(10_000).optional(),
  slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(120).optional(),
  ageRating: z.string().trim().max(40).optional(),
  startsAt: dateTime,
  endsAt: dateTime.optional(),
  salesStartsAt: dateTime,
  salesEndsAt: dateTime.optional(),
  timezone: z.string().trim().min(3).max(64),
  currencyCode: z.string().trim().length(3).transform((value) => value.toUpperCase()),
  venue: z.object({
    name: z.string().trim().min(2).max(160),
    addressSnapshot: z.record(z.unknown()).default({}),
    city: z.string().trim().min(2).max(120),
    state: z.string().trim().min(2).max(120),
    countryCode: z.string().trim().length(2).transform((value) => value.toUpperCase()),
    capacityTotal: quantity.optional(),
    timezone: z.string().trim().min(3).max(64),
  }).strict(),
  sectors: z.array(createSectorSchema).min(1).max(100),
}).strict().refine((value) => !value.endsAt || new Date(value.endsAt) > new Date(value.startsAt), {
  message: 'endsAt must be after startsAt', path: ['endsAt'],
}).refine((value) => !value.salesEndsAt || new Date(value.salesEndsAt) > new Date(value.salesStartsAt), {
  message: 'salesEndsAt must be after salesStartsAt', path: ['salesEndsAt'],
});

export const updateEventSchema = z.object({
  title: z.string().trim().min(2).max(180).optional(),
  description: z.string().trim().max(10_000).nullable().optional(),
  ageRating: z.string().trim().max(40).nullable().optional(),
  startsAt: dateTime.optional(),
  endsAt: dateTime.nullable().optional(),
  salesStartsAt: dateTime.optional(),
  salesEndsAt: dateTime.nullable().optional(),
  version: z.number().int().positive(),
}).strict().refine((value) => Object.keys(value).some((key) => key !== 'version'), {
  message: 'At least one mutable field is required',
});

export const eventDecisionSchema = z.object({
  note: z.string().trim().min(3).max(2_000).optional(),
  revision: z.number().int().positive(),
  version: z.number().int().positive(),
}).strict();

export const eventSuspendSchema = z.object({
  note: z.string().trim().min(3).max(2_000),
  version: z.number().int().positive(),
}).strict();

export const publicEventListQuerySchema = z.object({
  q: z.string().trim().min(1).max(120).optional(),
  categoryCode: z.string().trim().min(2).max(80).optional(),
  state: z.string().trim().min(2).max(120).optional(),
  startsAfter: z.string().datetime({ offset: true }).optional(),
  startsBefore: z.string().datetime({ offset: true }).optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(48).default(24),
}).strict();

export type PublicEventListQuery = z.infer<typeof publicEventListQuerySchema>;

export const eventListQuerySchema = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  organizerId: z.string().uuid().optional(),
  status: z.enum(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PUBLISHED', 'SUSPENDED', 'CANCELLED', 'FINISHED']).optional(),
}).strict();

export type CreateEventInput = z.infer<typeof createEventSchema>;
export type UpdateEventInput = z.infer<typeof updateEventSchema>;
export type EventDecisionInput = z.infer<typeof eventDecisionSchema>;
export type EventSuspendInput = z.infer<typeof eventSuspendSchema>;
export type EventListQuery = z.infer<typeof eventListQuerySchema>;
