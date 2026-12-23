import { apiFetch } from './api';
import type { EventFinanceReport, OrganizerBalance, PayoutPresentation } from '@jp2/contracts';

export interface ListPayoutsQuery {
  organizerId?: string | undefined;
  status?: string | undefined;
  limit?: number | undefined;
}

export function getBalance(organizerId?: string): Promise<OrganizerBalance> {
  const params = new URLSearchParams();
  if (organizerId) params.set('organizerId', organizerId);
  const query = params.toString();
  return apiFetch<OrganizerBalance>(`/finance/balance${query ? `?${query}` : ''}`);
}

export function getEventFinanceReport(eventId: string): Promise<EventFinanceReport> {
  return apiFetch<EventFinanceReport>(`/finance/events/${encodeURIComponent(eventId)}/report`);
}

export function listPayouts(query: ListPayoutsQuery = {}): Promise<{ items: PayoutPresentation[] }> {
  const params = new URLSearchParams();
  if (query.organizerId) params.set('organizerId', query.organizerId);
  if (query.status) params.set('status', query.status);
  if (query.limit) params.set('limit', String(query.limit));
  const queryString = params.toString();
  return apiFetch<{ items: PayoutPresentation[] }>(`/finance/payouts${queryString ? `?${queryString}` : ''}`);
}

export function createPayout(
  input: { amountCents: number; reason: string; organizerId?: string | undefined },
  idempotencyKey: string,
): Promise<PayoutPresentation> {
  return apiFetch<PayoutPresentation>('/finance/payouts', {
    method: 'POST',
    body: input,
    headers: { 'idempotency-key': idempotencyKey },
  });
}

export function cancelPayout(id: string, idempotencyKey: string): Promise<PayoutPresentation> {
  return apiFetch<PayoutPresentation>(`/finance/payouts/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    body: {},
    headers: { 'idempotency-key': idempotencyKey },
  });
}

/* ---------- Fluxo G: contas, providers, conciliação ---------- */

export interface PayoutAccountPresentation {
  id: string;
  organizerId: string;
  beneficiaryName: string;
  documentType: 'CPF' | 'CNPJ';
  documentLast4: string | null;
  bankType: 'pix' | 'bank';
  pixKeyLast4: string | null;
  bankCode: string | null;
  bankAccountLast4: string | null;
  bankAccountType: string | null;
  pspAccountId: string | null;
  validationStatus: 'PENDING_VALIDATION' | 'VALIDATED' | 'REJECTED' | 'SUSPENDED';
  payoutEnabled: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderConfigPresentation {
  id: string;
  providerCode: string;
  environment: 'test' | 'live';
  enabled: boolean;
  apiKeyLast4: string | null;
  apiSecretConfigured: boolean;
  webhookSecretConfigured: boolean;
  externalAccountId: string | null;
  transferParams: { maxTransferAmountCents?: number };
  lastVerifiedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ReconciliationReport {
  generatedAt: string;
  summary: { total: number; byStatus: Record<string, number>; diverged: number };
  items: Array<{
    payoutId: string; organizerId: string; status: string; amountCents: number;
    providerPayoutId: string | null; providerStatus: string | null;
    divergent: boolean; detail: string | null;
  }>;
}

export function listAccounts(organizerId?: string): Promise<{ items: PayoutAccountPresentation[] }> {
  const params = new URLSearchParams();
  if (organizerId) params.set('organizerId', organizerId);
  const query = params.toString();
  return apiFetch<{ items: PayoutAccountPresentation[] }>(`/finance/accounts${query ? `?${query}` : ''}`);
}

export function createAccount(
  input: Record<string, unknown>,
  idempotencyKey: string,
): Promise<PayoutAccountPresentation> {
  return apiFetch<PayoutAccountPresentation>('/finance/accounts', {
    method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function updateAccount(
  id: string,
  input: Record<string, unknown>,
  idempotencyKey: string,
): Promise<PayoutAccountPresentation> {
  return apiFetch<PayoutAccountPresentation>(`/finance/accounts/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function validateAccount(
  id: string,
  input: { validationStatus?: string; payoutEnabled?: boolean; version?: number },
  idempotencyKey: string,
): Promise<PayoutAccountPresentation> {
  return apiFetch<PayoutAccountPresentation>(`/finance/accounts/${encodeURIComponent(id)}/validate`, {
    method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function listProviderConfigs(): Promise<{ items: ProviderConfigPresentation[] }> {
  return apiFetch<{ items: ProviderConfigPresentation[] }>('/finance/provider-configs');
}

export function createProviderConfig(
  input: Record<string, unknown>,
  idempotencyKey: string,
): Promise<ProviderConfigPresentation> {
  return apiFetch<ProviderConfigPresentation>('/finance/provider-configs', {
    method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function updateProviderConfig(
  id: string,
  input: Record<string, unknown>,
  idempotencyKey: string,
): Promise<ProviderConfigPresentation> {
  return apiFetch<ProviderConfigPresentation>(`/finance/provider-configs/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function verifyProviderConfig(id: string): Promise<ProviderConfigPresentation> {
  return apiFetch<ProviderConfigPresentation>(`/finance/provider-configs/${encodeURIComponent(id)}/verify`, {
    method: 'POST', body: {},
  });
}

export function getReconciliationReport(organizerId?: string): Promise<ReconciliationReport> {
  const params = new URLSearchParams();
  if (organizerId) params.set('organizerId', organizerId);
  const query = params.toString();
  return apiFetch<ReconciliationReport>(`/finance/reconciliation${query ? `?${query}` : ''}`);
}

export function processPayout(id: string, idempotencyKey: string): Promise<PayoutPresentation> {
  return apiFetch<PayoutPresentation>(`/finance/payouts/${encodeURIComponent(id)}/process`, {
    method: 'POST', body: {}, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function approvePayout(id: string, idempotencyKey: string): Promise<PayoutPresentation> {
  return apiFetch<PayoutPresentation>(`/finance/payouts/${encodeURIComponent(id)}/approve`, {
    method: 'POST', body: {}, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function markPaidPayout(id: string, idempotencyKey: string): Promise<PayoutPresentation> {
  return apiFetch<PayoutPresentation>(`/finance/payouts/${encodeURIComponent(id)}/mark-paid`, {
    method: 'POST', body: {}, headers: { 'idempotency-key': idempotencyKey },
  });
}
