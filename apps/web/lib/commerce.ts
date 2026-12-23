import { apiFetch, ApiError, type ApiProblem } from './api';
import type {
  CommerceCatalog, CommerceOrder, CommercePix, CommerceTicket, CommerceTicketCredential, SessionResponse,
  CouponView, CreateCouponInput, CouponListQuery,
} from '@jp2/contracts';

export type { CommerceCatalog, CommerceOrder, CommercePix, CommerceTicket, CommerceTicketCredential, SessionResponse, CouponView, CreateCouponInput, CouponListQuery };
export { ApiError };
export type { ApiProblem };

export function buyerSession(): Promise<SessionResponse> {
  return apiFetch<SessionResponse>('/auth/session');
}

export function loginBuyer(body: { email: string; password: string }): Promise<SessionResponse> {
  return apiFetch<SessionResponse>('/auth/login', { method: 'POST', body });
}

export function registerBuyer(body: { email: string; password: string; fullName: string }): Promise<SessionResponse> {
  return apiFetch<SessionResponse>('/auth/register', { method: 'POST', body });
}

export function logoutBuyer(): Promise<void> {
  return apiFetch<void>('/auth/logout', { method: 'POST', body: {} });
}

export function verifyMfa(code: string): Promise<SessionResponse> {
  return apiFetch<SessionResponse>('/auth/mfa/verify', { method: 'POST', body: { code } });
}

export function enrollMfa(): Promise<{ provisioningUri: string }> {
  return apiFetch<{ provisioningUri: string }>('/auth/mfa/enroll', { method: 'POST', body: {} });
}

export function confirmMfa(code: string): Promise<SessionResponse> {
  return apiFetch<SessionResponse>('/auth/mfa/confirm', { method: 'POST', body: { code } });
}

export function checkoutCatalog(slug: string): Promise<CommerceCatalog> {
  return apiFetch<CommerceCatalog>(`/public/events/${encodeURIComponent(slug)}/checkout`);
}

export interface CreateOrderResponse {
  order: CommerceOrder;
  payment: CommercePix;
  correlationId?: string;
}

export function createOrder(input: { eventId: string; items: Array<{ ticketBatchId: string; quantity: number }>; campaignCode?: string | undefined; couponCode?: string | undefined }, idempotencyKey: string): Promise<CreateOrderResponse> {
  return apiFetch<CreateOrderResponse>('/orders', {
    method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function listOrders(): Promise<{ data: CommerceOrder[]; nextCursor: string | null }> {
  return apiFetch<{ data: CommerceOrder[]; nextCursor: string | null }>('/orders');
}

export function getOrder(id: string): Promise<CommerceOrder> {
  return apiFetch<CommerceOrder>(`/orders/${encodeURIComponent(id)}`);
}

export function getPix(id: string): Promise<{ order: CommerceOrder; payment: CommercePix }> {
  return apiFetch<{ order: CommerceOrder; payment: CommercePix }>(`/orders/${encodeURIComponent(id)}/pix`);
}

export function refreshOrder(id: string): Promise<{ reconciliation: unknown; order: CommerceOrder }> {
  return apiFetch<{ reconciliation: unknown; order: CommerceOrder }>(`/orders/${encodeURIComponent(id)}/refresh`, { method: 'POST', body: {} });
}

export function listTickets(orderId?: string): Promise<{ data: CommerceTicket[] }> {
  const query = orderId ? `?orderId=${encodeURIComponent(orderId)}` : '';
  return apiFetch<{ data: CommerceTicket[] }>(`/tickets${query}`);
}

export function ticketCredential(id: string): Promise<CommerceTicketCredential> {
  return apiFetch<CommerceTicketCredential>(`/tickets/${encodeURIComponent(id)}/credential`);
}

export function money(cents: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
}

export function readableError(error: unknown): string {
  if (error instanceof ApiError) {
    const suffix = error.problem.correlationId ? ` Referência de suporte: ${error.problem.correlationId}.` : '';
    return `${error.problem.detail}${suffix}`;
  }
  return error instanceof Error ? error.message : 'Erro inesperado.';
}

/** Coupon management (internal teams). */
export function listCoupons(query: Partial<CouponListQuery> = {}): Promise<{ items: CouponView[] }> {
  const params = new URLSearchParams();
  if (query.organizerId) params.set('organizerId', query.organizerId);
  if (query.active !== undefined) params.set('active', String(query.active));
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  const suffix = params.toString();
  return apiFetch<{ items: CouponView[] }>(`/coupons${suffix ? `?${suffix}` : ''}`);
}

export function createCoupon(input: CreateCouponInput, idempotencyKey: string): Promise<{ coupon: CouponView }> {
  return apiFetch<{ coupon: CouponView }>('/coupons', {
    method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function setCouponActive(id: string, active: boolean, version: number, idempotencyKey: string): Promise<{ coupon: CouponView }> {
  return apiFetch<{ coupon: CouponView }>(`/coupons/${encodeURIComponent(id)}/${active ? 'activate' : 'deactivate'}`, {
    method: 'POST', body: { version }, headers: { 'idempotency-key': idempotencyKey },
  });
}
