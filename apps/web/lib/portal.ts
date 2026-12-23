import { apiFetch, ApiError } from './api';

export interface PortalOrganizer {
  id: string;
  legalName: string;
  tradeName: string | null;
  status: string;
  version: number;
  isFictitious: boolean;
}

export interface PortalEvent {
  id: string;
  organizerId: string;
  title: string;
  slug: string;
  status: string;
  revision: number;
  version: number;
  startsAt: string;
  endsAt: string | null;
  salesStartsAt: string;
  salesEndsAt: string | null;
  timezone: string;
  currencyCode: string;
  isFictitious: boolean;
  description: string | null;
  ageRating: string | null;
  venue: { id: string; name: string; city: string; state: string; countryCode: string; timezone: string };
  category: { id: string; code: string; name: string };
  sectors: Array<{ id: string; name: string; description: string | null; sortOrder: number; inventory: { capacity: number; reservedQuantity: number; soldQuantity: number } | null; ticketTypes: Array<{ id: string; name: string; basePriceCents: number; batches: Array<{ id: string; name: string; priceCents: number; inventory: { totalQuantity: number; reservedQuantity: number; soldQuantity: number } | null }> }> }>;
  createdBy: { id: string; fullName: string } | null;
  lastModifiedBy: { id: string; fullName: string } | null;
}

export interface PortalOrganizersResponse { items: PortalOrganizer[] }
export interface PortalEventsResponse { items: PortalEvent[]; nextCursor: string | null }

export function listOwnOrganizers(): Promise<PortalOrganizersResponse> {
  return apiFetch<PortalOrganizersResponse>('/organizers?limit=50');
}

export function listOwnEvents(status?: string): Promise<PortalEventsResponse> {
  const query = status ? `?status=${encodeURIComponent(status)}&limit=50` : '?limit=50';
  return apiFetch<PortalEventsResponse>(`/events${query}`);
}

export interface CreateEventPayload {
  organizerId: string;
  categoryCode: string;
  title: string;
  description?: string | undefined;
  slug?: string | undefined;
  ageRating?: string | undefined;
  startsAt: string;
  endsAt?: string | null;
  salesStartsAt: string;
  salesEndsAt?: string | null;
  timezone: string;
  currencyCode: string;
  venue: { name: string; addressSnapshot: Record<string, unknown>; city: string; state: string; countryCode: string; capacityTotal?: number | undefined; timezone: string };
  sectors: Array<{ name: string; description?: string | undefined; capacity: number; sortOrder: number; ticketTypes: Array<{ name: string; description?: string | undefined; basePriceCents: number; minQuantityPerOrder: number; maxQuantityPerOrder?: number | undefined; transferable: boolean; batches: Array<{ name: string; priceCents: number; totalQuantity: number; salesStartsAt: string; salesEndsAt?: string | null | undefined }> }> }>;
}

export function createEvent(input: CreateEventPayload, idempotencyKey: string): Promise<PortalEvent> {
  return apiFetch<PortalEvent>('/events', {
    method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function updateEvent(id: string, input: { title?: string; description?: string | null; ageRating?: string | null; startsAt?: string; endsAt?: string | null; salesStartsAt?: string; salesEndsAt?: string | null; version: number }, idempotencyKey: string): Promise<PortalEvent> {
  return apiFetch<PortalEvent>(`/events/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function publishEvent(id: string, input: { revision: number; version: number }, idempotencyKey: string): Promise<PortalEvent> {
  return apiFetch<PortalEvent>(`/events/${encodeURIComponent(id)}/publish`, {
    method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function suspendEvent(id: string, input: { note: string; version: number }, idempotencyKey: string): Promise<PortalEvent> {
  return apiFetch<PortalEvent>(`/events/${encodeURIComponent(id)}/suspend`, {
    method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export { ApiError };
