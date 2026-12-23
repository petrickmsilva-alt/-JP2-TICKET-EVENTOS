import { z } from 'zod';

/** Outcomes recorded in the check-in log (mirrors the DB CHECK constraint). */
export const checkinOutcomeSchema = z.enum(['SUCCESS', 'DUPLICATE', 'BLOCKED', 'INVALID']);
export type CheckinOutcome = z.infer<typeof checkinOutcomeSchema>;

/** Query for the operational check-in log listing. */
export const checkinLogsQuerySchema = z.object({
  eventId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();
export type CheckinLogsQueryInput = z.infer<typeof checkinLogsQuerySchema>;

export interface CheckinLogEntry {
  id: string;
  ticketId: string | null;
  eventId: string;
  outcome: CheckinOutcome;
  detailCode: string | null;
  createdAt: string;
}

export interface CheckinStats {
  eventId: string;
  eventTitle: string;
  total: number;
  success: number;
  duplicate: number;
  blocked: number;
  invalid: number;
  distinctTickets: number;
  lastSuccessAt: string | null;
}

export interface CheckinResult {
  outcome: CheckinOutcome;
  detailCode: string | null;
  ticketId?: string;
  eventId?: string;
  eventTitle?: string;
  sector?: string;
  usedAt?: string | null;
  correlationId: string;
}
