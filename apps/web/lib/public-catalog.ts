import type { ApiError } from './api';
import { apiFetch } from './api';

export interface PublicCatalogEvent {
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
  category: { code: string; name: string };
  venue: { name: string; city: string; state: string; countryCode: string; timezone: string };
}

export interface PublicCatalogResponse {
  items: PublicCatalogEvent[];
  nextCursor: string | null;
  categories: { code: string; name: string }[];
}

export interface PublicCatalogFilters {
  q?: string | undefined;
  categoryCode?: string | undefined;
  state?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

export async function fetchPublicCatalog(filters: PublicCatalogFilters = {}): Promise<PublicCatalogResponse> {
  const query = new URLSearchParams();
  if (filters.q) query.set('q', filters.q);
  if (filters.categoryCode) query.set('categoryCode', filters.categoryCode);
  if (filters.state) query.set('state', filters.state);
  if (filters.cursor) query.set('cursor', filters.cursor);
  if (filters.limit) query.set('limit', String(filters.limit));
  const suffix = query.toString() ? `?${query.toString()}` : '';
  return apiFetch<PublicCatalogResponse>(`/public/events${suffix}`);
}

export { apiFetch };
export type { ApiError };
