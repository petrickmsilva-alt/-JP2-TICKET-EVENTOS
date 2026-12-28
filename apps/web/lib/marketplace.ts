import type { ApiError } from './api';
import { apiFetch } from './api';

/**
 * Fluxo I — Vitrine pública.
 *
 * Client-side fetchers hit relative /api/v1 same-origin (proxied by the Next
 * server). Server-side fetchers below read through API_PROXY_URL and are only
 * called from Server Components / route handlers (never from the browser).
 */

export interface PublicEventSummary {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  ageRating: string | null;
  startsAt: string;
  endsAt: string | null;
  salesStartsAt: string;
  salesEndsAt: string | null;
  timezone: string;
  currencyCode: string;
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
  visits?: number;
}

export interface PublicListResponse {
  items: PublicEventSummary[];
  nextCursor: string | null;
  total: number;
  categories: { code: string; name: string; eventCount: number }[];
}

export interface PublicFeaturedResponse {
  items: PublicEventSummary[];
  total: number;
}

export interface PublicCategoriesResponse {
  items: { code: string; name: string; eventCount: number }[];
}

export interface PublicCityRow {
  city: string;
  state: string;
  eventCount: number;
}

export interface PublicCitiesResponse {
  items: PublicCityRow[];
}

export interface PublicOrganizerResponse {
  id: string;
  name: string;
  tradeName: string | null;
  isFictitious: boolean;
  publishedEventsCount: number;
  upcomingEventsCount: number;
  events: PublicEventSummary[];
}

export interface PublicListFilters {
  q?: string | undefined;
  categoryCode?: string | undefined;
  city?: string | undefined;
  state?: string | undefined;
  sort?: 'relevance' | 'date' | 'popularity' | undefined;
  minPriceCents?: number | undefined;
  maxPriceCents?: number | undefined;
  freeOnly?: boolean | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

function queryString(filters: Record<string, string | number | boolean | undefined | null>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

/* ---------- Browser-side (same-origin, never credentials from other hosts) ---------- */

export function fetchMarketplace(filters: PublicListFilters = {}): Promise<PublicListResponse> {
  return apiFetch<PublicListResponse>(`/public/marketplace/events${queryString({
    q: filters.q,
    categoryCode: filters.categoryCode,
    city: filters.city,
    state: filters.state,
    sort: filters.sort,
    minPriceCents: filters.minPriceCents,
    maxPriceCents: filters.maxPriceCents,
    freeOnly: filters.freeOnly === true ? 'true' : undefined,
    cursor: filters.cursor,
    limit: filters.limit,
  })}`);
}

export function fetchFeatured(): Promise<PublicFeaturedResponse> {
  return apiFetch<PublicFeaturedResponse>('/public/marketplace/events/featured');
}

export function fetchMarketplaceCategories(): Promise<PublicCategoriesResponse> {
  return apiFetch<PublicCategoriesResponse>('/public/marketplace/categories');
}

export function fetchMarketplaceCities(limit = 24): Promise<PublicCitiesResponse> {
  return apiFetch<PublicCitiesResponse>(`/public/marketplace/cities${queryString({ limit })}`);
}

export function fetchMarketplaceOrganizer(id: string, limit = 12): Promise<PublicOrganizerResponse> {
  return apiFetch<PublicOrganizerResponse>(`/public/marketplace/organizers/${encodeURIComponent(id)}${queryString({ limit })}`);
}

/* ---------- Server-side (RSC / route handlers; API_PROXY_URL) ---------- */

function apiOrigin(): URL | null {
  const configured = process.env.API_PROXY_URL ?? process.env.API_INTERNAL_URL;
  if (!configured) return null;
  try {
    const target = new URL(configured);
    if (!['http:', 'https:'].includes(target.protocol)) return null;
    return target;
  } catch {
    return null;
  }
}

function withApi<T>(path: string, revalidate = 60): Promise<T | null> {
  const target = apiOrigin();
  if (!target) return Promise.resolve(null);
  return fetch(new URL(path, target), {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(5_000),
    next: { revalidate },
  })
    .then(async (response) => {
      if (!response.ok) return null;
      return await response.json() as T;
    })
    .catch(() => null);
}

export function fetchFeaturedServer(): Promise<PublicFeaturedResponse | null> {
  return withApi<PublicFeaturedResponse>('/api/v1/public/marketplace/events/featured', 300);
}

export function fetchCategoriesServer(): Promise<PublicCategoriesResponse | null> {
  return withApi<PublicCategoriesResponse>('/api/v1/public/marketplace/categories', 300);
}

export function fetchCitiesServer(limit = 24): Promise<PublicCitiesResponse | null> {
  return withApi<PublicCitiesResponse>(`/api/v1/public/marketplace/cities?limit=${limit}`, 300);
}

export function fetchOrganizerServer(id: string, limit = 12): Promise<PublicOrganizerResponse | null> {
  return withApi<PublicOrganizerResponse>(`/api/v1/public/marketplace/organizers/${encodeURIComponent(id)}?limit=${limit}`, 60);
}

export function fetchSitemapEvents(limit = 500): Promise<PublicListResponse | null> {
  return withApi<PublicListResponse>(`/api/v1/public/marketplace/events?limit=${limit}&sort=date`, 3600);
}

export function fetchMarketplaceServer(filters: PublicListFilters): Promise<PublicListResponse | null> {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.categoryCode) params.set('categoryCode', filters.categoryCode);
  if (filters.city) params.set('city', filters.city);
  if (filters.state) params.set('state', filters.state);
  if (filters.sort) params.set('sort', filters.sort);
  if (filters.freeOnly) params.set('freeOnly', 'true');
  if (filters.minPriceCents !== undefined) params.set('minPriceCents', String(filters.minPriceCents));
  if (filters.maxPriceCents !== undefined) params.set('maxPriceCents', String(filters.maxPriceCents));
  if (filters.limit) params.set('limit', String(filters.limit));
  const text = params.toString();
  return withApi<PublicListResponse>(`/api/v1/public/marketplace/events${text ? `?${text}` : ''}`, 300);
}

/* ---------- Favorites / newsletter (authenticated, session-cookie only) ---------- */

// Shape returned by GET /marketplace/favorites (published events only).
export interface FavoriteItem {
  id: string;
  title: string;
  slug: string;
  startsAt: string | null;
  endsAt: string | null;
  salesStartsAt: string | null;
  ageRating: string | null;
  isFictitious: boolean;
  category: { code: string; name: string } | null;
  venue: { name: string; city: string; state: string; countryCode: string; timezone: string } | null;
}

export function fetchFavorites(): Promise<{ items: FavoriteItem[]; total: number }> {
  return apiFetch<{ items: FavoriteItem[]; total: number }>('/marketplace/favorites');
}

export function addFavorite(eventId: string): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>('/marketplace/favorites', { method: 'POST', body: { eventId } });
}

export function removeFavorite(eventId: string): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>(`/marketplace/favorites/${encodeURIComponent(eventId)}`, { method: 'DELETE' });
}

export function subscribeNewsletter(email: string, consentVersion = '2026-12'): Promise<{ subscribed: boolean; unsubscribed: boolean }> {
  return apiFetch<{ subscribed: boolean; unsubscribed: boolean }>('/marketplace/newsletter/subscribe', {
    method: 'POST',
    body: { email, consent: true, consentVersion },
  });
}

export function unsubscribeNewsletter(email: string): Promise<{ unsubscribed: boolean }> {
  return apiFetch<{ unsubscribed: boolean }>('/marketplace/newsletter/unsubscribe', {
    method: 'POST',
    body: { email },
  });
}

export type { ApiError };

export interface MultiCategoryResponse {
  items: PublicEventSummary[];
  categories: { code: string; name: string; eventCount: number }[];
}

/** Fetch events across several category codes (server-side) and merge by date. */
export async function fetchMarketplaceByCategories(codes: string[], limit = 24): Promise<MultiCategoryResponse | null> {
  const trimmed = codes.map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (trimmed.length === 0) return null;
  const target = apiOrigin();
  if (!target) return null;
  try {
    const settled = await Promise.all(
      trimmed.map((code) =>
        fetch(new URL(`/api/v1/public/marketplace/events?categoryCode=${encodeURIComponent(code)}&sort=date&limit=${limit}`, target), {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(5_000),
          next: { revalidate: 300 },
        }).then((response) => (response.ok ? (response.json() as Promise<PublicListResponse>) : null)).catch(() => null),
      ),
    );
    const merged: PublicEventSummary[] = [];
    const seen = new Set<string>();
    const categories = new Map<string, { code: string; name: string; eventCount: number }>();
    for (const response of settled) {
      if (!response) continue;
      for (const item of response.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        merged.push(item);
      }
      for (const category of response.categories) {
        if (!categories.has(category.code)) categories.set(category.code, category);
      }
    }
    merged.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
    return { items: merged, categories: [...categories.values()] };
  } catch {
    return null;
  }
}
