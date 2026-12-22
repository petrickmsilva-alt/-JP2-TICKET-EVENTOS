import { z } from 'zod';

export const ledgerEntryKinds = [
  'GROSS_SALE',
  'PLATFORM_FEE',
  'PSP_FEE',
  'NET_REVENUE',
  'REFUND_ADJUSTMENT',
  'CHARGEBACK',
  'ADJUSTMENT',
] as const;

export const refundRequestSchema = z.object({
  orderId: z.string().uuid(),
  amountCents: z.number().int().min(1).max(100_000_000),
  reason: z.string().trim().min(1).max(500),
}).strict();

export const refundDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().min(1).max(500).optional(),
}).strict();

export const financeLedgerQuerySchema = z.object({
  orderId: z.string().uuid().optional(),
  eventId: z.string().uuid().optional(),
  kind: z.enum(ledgerEntryKinds).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

export const financeRefundQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  status: z.enum(['REQUESTED', 'COMPLETED', 'REJECTED']).optional(),
}).strict();

export type LedgerEntryKind = typeof ledgerEntryKinds[number];
export type CreateRefundRequestInput = z.infer<typeof refundRequestSchema>;
export type RefundDecisionInput = z.infer<typeof refundDecisionSchema>;
export type FinanceLedgerQuery = z.infer<typeof financeLedgerQuerySchema>;
export type FinanceRefundQuery = z.infer<typeof financeRefundQuerySchema>;
