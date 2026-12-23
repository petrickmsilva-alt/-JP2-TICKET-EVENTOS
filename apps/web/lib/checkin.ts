import { apiFetch } from './api';
import type { CheckinResult, CheckinLogEntry, CheckinStats } from '@jp2/contracts';

export interface ListCheckinLogsQuery {
  eventId?: string | undefined;
  limit?: number | undefined;
}

export function validateCheckin(credential: string): Promise<CheckinResult> {
  return apiFetch<CheckinResult>('/checkin/validate', { method: 'POST', body: { credential } });
}

export function listCheckinLogs(query: ListCheckinLogsQuery = {}): Promise<{ data: CheckinLogEntry[] }> {
  const params = new URLSearchParams();
  if (query.eventId) params.set('eventId', query.eventId);
  if (query.limit) params.set('limit', String(query.limit));
  const queryString = params.toString();
  return apiFetch<{ data: CheckinLogEntry[] }>(`/checkin/logs${queryString ? `?${queryString}` : ''}`);
}

export function checkinStats(eventId: string): Promise<CheckinStats> {
  return apiFetch<CheckinStats>(`/checkin/stats?eventId=${encodeURIComponent(eventId)}`);
}
