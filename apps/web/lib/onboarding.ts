import { apiFetch } from './api';
import type {
  OnboardingDetail, OnboardingEventPresentation, OnboardingIndicator, OnboardingQueueItem,
  CorrectionRequestPresentation,
} from '@jp2/contracts';

export interface OnboardingQueueResponse {
  items: OnboardingQueueItem[];
  indicators: OnboardingIndicator[];
}

export function listOnboardingQueue(query: { status?: string | undefined; limit?: number | undefined } = {}): Promise<OnboardingQueueResponse> {
  const params = new URLSearchParams();
  if (query.status) params.set('status', query.status);
  if (query.limit) params.set('limit', String(query.limit));
  const qs = params.toString();
  return apiFetch<OnboardingQueueResponse>(`/organizers/onboarding/queue${qs ? `?${qs}` : ''}`);
}

export function getOnboardingDetail(organizerId: string): Promise<OnboardingDetail> {
  return apiFetch<OnboardingDetail>(`/organizers/${encodeURIComponent(organizerId)}/onboarding`);
}

export function getOnboardingHistory(organizerId: string): Promise<{ items: OnboardingEventPresentation[] }> {
  return apiFetch<{ items: OnboardingEventPresentation[] }>(`/organizers/${encodeURIComponent(organizerId)}/onboarding/history`);
}

export function registerOrganizer(
  organizerId: string,
  input: { registrationType?: 'PF' | 'PJ'; representativeName?: string; representativeDocument?: string; validationNotes?: string; version: number },
  idempotencyKey: string,
): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>(`/organizers/${encodeURIComponent(organizerId)}/onboarding/register`, {
    method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function onboardingAction(
  organizerId: string,
  action: 'approve' | 'reject' | 'complement' | 'block' | 'unblock',
  input: { note?: string; reason?: string; version: number },
  idempotencyKey: string,
): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>(`/organizers/${encodeURIComponent(organizerId)}/onboarding/${action}`, {
    method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey },
  });
}

export function requestCorrection(
  organizerId: string,
  input: { reason: string },
  idempotencyKey: string,
): Promise<{ id: string; status: string; reason: string; onboardingStatus: string }> {
  return apiFetch<{ id: string; status: string; reason: string; onboardingStatus: string }>(
    `/organizers/${encodeURIComponent(organizerId)}/onboarding/corrections`,
    { method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey } },
  );
}

export function reviewCorrection(
  organizerId: string,
  correctionId: string,
  input: { approve: boolean; note?: string; version: number },
  idempotencyKey: string,
): Promise<CorrectionRequestPresentation> {
  return apiFetch<CorrectionRequestPresentation>(
    `/organizers/${encodeURIComponent(organizerId)}/onboarding/corrections/${encodeURIComponent(correctionId)}/review`,
    { method: 'POST', body: input, headers: { 'idempotency-key': idempotencyKey } },
  );
}
