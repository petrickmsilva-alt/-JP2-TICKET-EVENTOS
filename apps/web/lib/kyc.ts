import { apiFetch } from './api';
import type { KycCasePresentation, KycProviderConfigPresentation } from '@jp2/contracts';

export interface KycCasesList {
  items: KycCasePresentation[];
  latest: KycCasePresentation | null;
}

export function listKycProviders(): Promise<{ items: KycProviderConfigPresentation[] }> {
  return apiFetch<{ items: KycProviderConfigPresentation[] }>('/kyc/providers');
}

export function createKycProvider(input: { providerCode: string; environment: 'test' | 'live'; enabled?: boolean; webhookSecret?: string }, idempotencyKey: string): Promise<KycProviderConfigPresentation> {
  return apiFetch<KycProviderConfigPresentation>('/kyc/providers', {
    method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function updateKycProvider(
  id: string,
  input: { enabled?: boolean; webhookSecret?: string; version: number },
  idempotencyKey: string,
): Promise<KycProviderConfigPresentation> {
  return apiFetch<KycProviderConfigPresentation>(`/kyc/providers/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function verifyKycProvider(id: string): Promise<KycProviderConfigPresentation> {
  return apiFetch<KycProviderConfigPresentation>(`/kyc/providers/${encodeURIComponent(id)}/verify`, { method: 'POST', body: {} });
}

export function activateKycProviderLive(id: string, input: { reason: string; version: number }, idempotencyKey: string): Promise<KycProviderConfigPresentation> {
  return apiFetch<KycProviderConfigPresentation>(`/kyc/providers/${encodeURIComponent(id)}/activate-live`, {
    method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function listKycCases(organizerId: string): Promise<KycCasesList> {
  return apiFetch<KycCasesList>(`/organizers/${encodeURIComponent(organizerId)}/kyc`);
}

export function startKycCase(organizerId: string, idempotencyKey: string): Promise<KycCasePresentation> {
  return apiFetch<KycCasePresentation>(`/organizers/${encodeURIComponent(organizerId)}/kyc/start`, {
    method: 'POST', body: {}, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function simulateKycOutcome(
  organizerId: string,
  caseId: string,
  input: { outcome: 'PASSED' | 'FAILED' | 'REQUIRES_ACTION'; note?: string },
): Promise<KycCasePresentation> {
  return apiFetch<KycCasePresentation>(`/organizers/${encodeURIComponent(organizerId)}/kyc/simulate/${encodeURIComponent(caseId)}`, {
    method: 'POST', body: input,
  });
}

export function reviewKycCase(
  organizerId: string,
  caseId: string,
  input: { decision: 'PASSED' | 'FAILED'; note?: string; version: number },
  idempotencyKey: string,
): Promise<KycCasePresentation> {
  return apiFetch<KycCasePresentation>(`/organizers/${encodeURIComponent(organizerId)}/kyc/cases/${encodeURIComponent(caseId)}/review`, {
    method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}
