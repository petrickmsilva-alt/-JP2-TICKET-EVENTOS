import { z } from 'zod';

export const ledgerEntryKinds = [
  'GROSS_SALE',
  'PLATFORM_FEE',
  'PSP_FEE',
  'NET_REVENUE',
  'REFUND_ADJUSTMENT',
  'CHARGEBACK',
  'ADJUSTMENT',
  'PAYOUT_HOLD',
  'PAYOUT_RELEASE',
  'PAYOUT_PAID',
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

/** Payout lifecycle. REQUESTED is the only state a human may cancel. */
export const payoutStatusSchema = z.enum(['REQUESTED', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED', 'FAILED', 'REQUIRES_ACTION']);
export type PayoutStatus = z.infer<typeof payoutStatusSchema>;

export const payoutRequestSchema = z.object({
  amountCents: z.number().int().min(1).max(100_000_000),
  reason: z.string().trim().min(1).max(500),
  organizerId: z.string().uuid().optional(),
}).strict();

export const payoutApproveSchema = z.object({}).strict();

export const payoutRejectSchema = z.object({
  reason: z.string().trim().min(1).max(500),
}).strict();

export const payoutListQuerySchema = z.object({
  organizerId: z.string().uuid().optional(),
  status: payoutStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

export const balanceQuerySchema = z.object({
  organizerId: z.string().uuid().optional(),
}).strict();

export const eventReportQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

export type LedgerEntryKind = typeof ledgerEntryKinds[number];
export type CreateRefundRequestInput = z.infer<typeof refundRequestSchema>;
export type RefundDecisionInput = z.infer<typeof refundDecisionSchema>;
export type FinanceLedgerQuery = z.infer<typeof financeLedgerQuerySchema>;
export type FinanceRefundQuery = z.infer<typeof financeRefundQuerySchema>;
export type CreatePayoutInput = z.infer<typeof payoutRequestSchema>;
export type PayoutRejectInput = z.infer<typeof payoutRejectSchema>;
export type PayoutListQuery = z.infer<typeof payoutListQuerySchema>;
export type BalanceQuery = z.infer<typeof balanceQuerySchema>;
export type EventReportQuery = z.infer<typeof eventReportQuerySchema>;

export interface PayoutPresentation {
  id: string;
  organizerId: string;
  requestedBy: string;
  decidedBy: string | null;
  amountCents: number;
  currencyCode: string;
  status: string;
  reason: string;
  providerPayoutId: string | null;
  correlationId: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  providerFailureReason?: string | null;
}

export interface OrganizerBalance {
  organizerId: string;
  grossCents: number;
  refundedCents: number;
  platformFeesCents: number;
  pspFeesCents: number;
  netAccruedCents: number;
  requestedOrProcessingCents: number;
  availableCents: number;
  pendingCents: number;
  blockedCents: number;
  refundsCompleted: number;
  payoutsRequested: number;
  payoutsPaid: number;
}

export interface EventFinanceReport {
  eventId: string;
  eventTitle: string;
  grossCents: number;
  platformFeesCents: number;
  pspFeesCents: number;
  netAccruedCents: number;
  refundedCents: number;
  ordersTotal: number;
  ordersPaid: number;
  ordersPending: number;
}

/* ---------------- Fluxo G: contas, provider PSP, webhooks, conciliação ---------------- */

export const payoutAccountDocumentTypes = ['CPF', 'CNPJ'] as const;
export type PayoutAccountDocumentType = typeof payoutAccountDocumentTypes[number];

export const payoutAccountBankTypes = ['pix', 'bank'] as const;
export type PayoutAccountBankType = typeof payoutAccountBankTypes[number];

export const payoutAccountValidationStatus = ['PENDING_VALIDATION', 'VALIDATED', 'REJECTED', 'SUSPENDED'] as const;
export type PayoutAccountValidationStatus = typeof payoutAccountValidationStatus[number];

const payoutAccountBase = {
  beneficiaryName: z.string().trim().min(2).max(200),
  documentType: z.enum(payoutAccountDocumentTypes),
  document: z.string().trim().min(10).max(20),
  bankType: z.enum(payoutAccountBankTypes),
  pspAccountId: z.string().trim().min(1).max(200).optional(),
  version: z.number().int().min(1).optional(),
};

export const payoutAccountCreateSchema = z.object({
  ...payoutAccountBase,
  organizerId: z.string().uuid(),
  pixKey: z.string().trim().min(3).max(200).optional(),
  bankCode: z.string().trim().min(2).max(8).optional(),
  bankBranch: z.string().trim().min(1).max(20).optional(),
  bankAccountNumber: z.string().trim().min(5).max(30).optional(),
  bankAccountType: z.enum(['CHECKING', 'SAVINGS']).optional(),
  validationStatus: z.enum(payoutAccountValidationStatus).optional(),
  payoutEnabled: z.boolean().optional(),
}).strict().superRefine((value, context) => {
  if (value.bankType === 'pix' && !value.pixKey) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['pixKey'], message: 'Pix accounts require a Pix key' });
  }
  if (value.bankType === 'bank') {
    if (!value.bankAccountNumber) context.addIssue({ code: z.ZodIssueCode.custom, path: ['bankAccountNumber'], message: 'Bank accounts require an account number' });
    if (!value.bankCode) context.addIssue({ code: z.ZodIssueCode.custom, path: ['bankCode'], message: 'Bank accounts require a bank code' });
  }
});

export const payoutAccountUpdateSchema = z.object({
  beneficiaryName: payoutAccountBase.beneficiaryName.optional(),
  document: payoutAccountBase.document.optional(),
  bankType: payoutAccountBase.bankType.optional(),
  pixKey: z.string().trim().min(3).max(200).optional(),
  bankCode: z.string().trim().min(2).max(8).optional(),
  bankBranch: z.string().trim().min(1).max(20).optional(),
  bankAccountNumber: z.string().trim().min(5).max(30).optional(),
  bankAccountType: z.enum(['CHECKING', 'SAVINGS']).optional(),
  pspAccountId: z.string().trim().min(1).max(200).optional(),
  validationStatus: z.enum(payoutAccountValidationStatus).optional(),
  payoutEnabled: z.boolean().optional(),
  version: z.number().int().min(1),
}).strict();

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
  validationStatus: PayoutAccountValidationStatus;
  payoutEnabled: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PayoutAccountHistoryEntry {
  id: string;
  action: 'CREATED' | 'UPDATED' | 'STATUS_CHANGED' | 'RETIRED';
  actorUserId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  createdAt: string;
}

export const providerEnvironmentSchema = z.enum(['test', 'live']);
export type ProviderEnvironment = z.infer<typeof providerEnvironmentSchema>;

export const providerConfigCreateSchema = z.object({
  providerCode: z.string().trim().min(2).max(64),
  environment: providerEnvironmentSchema,
  apiKey: z.string().trim().min(1).max(500).optional(),
  apiSecret: z.string().trim().min(1).max(500).optional(),
  webhookSecret: z.string().trim().min(1).max(500).optional(),
  externalAccountId: z.string().trim().min(1).max(200).optional(),
  transferParams: z.object({
    maxTransferAmountCents: z.number().int().min(1).max(100_000_000).optional(),
  }).strict().optional(),
  enabled: z.boolean().optional(),
}).strict();

export const providerConfigUpdateSchema = z.object({
  apiKey: z.string().trim().min(1).max(500).optional(),
  apiSecret: z.string().trim().min(1).max(500).optional(),
  webhookSecret: z.string().trim().min(1).max(500).optional(),
  externalAccountId: z.string().trim().min(1).max(200).optional(),
  transferParams: z.object({
    maxTransferAmountCents: z.number().int().min(1).max(100_000_000).optional(),
  }).strict().optional(),
  enabled: z.boolean().optional(),
  // Justificativa obrigatória para ativar LIVE (auditada).
  reason: z.string().trim().min(20).max(2_000).optional(),
  version: z.number().int().min(1),
}).strict();

export interface ProviderConfigPresentation {
  id: string;
  providerCode: string;
  environment: ProviderEnvironment;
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

export const payoutWebhookEventSchema = z.object({
  providerPayoutId: z.string().trim().min(1).max(200),
  providerEventId: z.string().trim().min(1).max(200),
  event: z.enum(['approved', 'processing', 'paid', 'failed', 'requires_action']),
  occurredAt: z.string().datetime(),
}).strict();
export type PayoutWebhookEventInput = z.infer<typeof payoutWebhookEventSchema>;

export const reconciliationQuerySchema = z.object({
  organizerId: z.string().uuid().optional(),
}).strict();

export interface ReconciliationReport {
  generatedAt: string;
  summary: {
    total: number;
    byStatus: Record<string, number>;
    diverged: number;
  };
  items: Array<{
    payoutId: string;
    organizerId: string;
    status: string;
    amountCents: number;
    providerPayoutId: string | null;
    providerStatus: string | null;
    divergent: boolean;
    detail: string | null;
  }>;
}

export type PayoutAccountCreateInput = z.infer<typeof payoutAccountCreateSchema>;
export type PayoutAccountUpdateInput = z.infer<typeof payoutAccountUpdateSchema>;
export type ProviderConfigCreateInput = z.infer<typeof providerConfigCreateSchema>;
export type ProviderConfigUpdateInput = z.infer<typeof providerConfigUpdateSchema>;
export type ReconciliationQuery = z.infer<typeof reconciliationQuerySchema>;
