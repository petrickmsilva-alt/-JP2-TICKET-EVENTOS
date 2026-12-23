import { z } from 'zod';

/**
 * Fluxo I — Vitrine pública (descoberta, divulgação e conversão).
 *
 * A vitrine pública expõe apenas eventos PUBLISHED; o dono do evento não é
 * revelado além do nome público do organizador. Dados de preços vêm dos
 * lotes/inventários realmente disponíveis (não são inflados em runtime).
 */

export const PUBLIC_EVENT_SORTS = ['relevance', 'date', 'popularity'] as const;
export type PublicEventSort = typeof PUBLIC_EVENT_SORTS[number];

export const MARKETPLACE_KINDS = ['visit', 'search', 'share', 'checkout_start'] as const;
export type MarketplaceKind = typeof MARKETPLACE_KINDS[number];

const isoDate = z.string().datetime({ offset: true });

export const publicEventListQuerySchema = z.object({
  q: z.string().trim().min(1).max(120).optional(),
  categoryCode: z.string().trim().min(2).max(80).optional(),
  city: z.string().trim().min(2).max(120).optional(),
  state: z.string().trim().min(2).max(120).optional(),
  startsAfter: isoDate.optional(),
  startsBefore: isoDate.optional(),
  minPriceCents: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  maxPriceCents: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  freeOnly: z.coerce.boolean().optional(),
  sort: z.enum(PUBLIC_EVENT_SORTS).default('relevance'),
  cursor: z.string().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(48).default(24),
}).strict();
export type PublicEventListQuery = z.infer<typeof publicEventListQuerySchema>;

export const publicOrganizerQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(24),
}).strict();
export type PublicOrganizerQuery = z.infer<typeof publicOrganizerQuerySchema>;

export const featuredFlagSchema = z.object({
  enabled: z.boolean(),
  order: z.number().int().min(0).max(9_999).optional(),
  version: z.number().int().positive().optional(),
}).strict();
export type FeaturedFlagInput = z.infer<typeof featuredFlagSchema>;

export const favoriteCreateSchema = z.object({
  eventId: z.string().uuid(),
}).strict();
export type FavoriteCreateInput = z.infer<typeof favoriteCreateSchema>;

export const newsletterSubscribeSchema = z.object({
  email: z.string().trim().email().max(254),
  consent: z.literal(true),
  consentVersion: z.string().trim().min(2).max(40).default('2026-12'),
  path: z.string().trim().max(200).optional(),
}).strict();
export type NewsletterSubscribeInput = z.infer<typeof newsletterSubscribeSchema>;

export const newsletterUnsubscribeSchema = z.object({
  email: z.string().trim().email().max(254),
}).strict();
export type NewsletterUnsubscribeInput = z.infer<typeof newsletterUnsubscribeSchema>;

export interface PublicEventSummary {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  salesStartsAt: string;
  salesEndsAt: string | null;
  timezone: string;
  currencyCode: string;
  ageRating: string | null;
  isFictitious: boolean;
  isFeatured: boolean;
  category: { code: string; name: string };
  venue: { name: string; city: string; state: string; countryCode: string; timezone: string };
  organizer: { id: string; name: string; tradeName: string | null };
  minPriceCents: number;
  maxPriceCents: number;
  availableQuantity: number;
  free: boolean;
  salePhase: 'pre_sale' | 'selling' | 'sold_out' | 'closed';
}

export interface PublicOrganizerSummary {
  id: string;
  name: string;
  tradeName: string | null;
  isFictitious: boolean;
  publishedEventsCount: number;
  upcomingEventsCount: number;
  events: PublicEventSummary[];
}

export interface PublicCitySummary {
  city: string;
  state: string;
  eventCount: number;
}

export interface PublicCategorySummary {
  code: string;
  name: string;
  eventCount: number;
}

export type PublicEventSummaryInput = PublicEventSummary;
