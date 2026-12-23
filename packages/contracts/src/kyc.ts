import { z } from 'zod';

/**
 * Fluxo H — KYC.
 *
 * O provedor KYC é um adapter plugável (nunca um contrato jurídico inventado).
 * Regras de exigência por PSP/contrato são configuradas por ambiente, não
 * por este documento. Nenhum provedor LIVE real é configurado neste
 * ambiente — a plataforma permanece em TEST até o Diretor finalizar os
 * cadastros e autorizar explicitamente a ativação.
 */

export const KYC_STATUSES = ['PENDING', 'UNDER_REVIEW', 'PASSED', 'FAILED', 'REQUIRES_ACTION', 'MANUAL_REVIEW'] as const;
export type KycStatus = typeof KYC_STATUSES[number];

export const kycOutcomeSchema = z.enum(['PASSED', 'FAILED', 'REQUIRES_ACTION']);
export type KycOutcome = z.infer<typeof kycOutcomeSchema>;

export const kycCaseReviewSchema = z.object({
  decision: z.enum(['PASSED', 'FAILED']),
  note: z.string().trim().min(3).max(2_000).optional(),
  version: z.number().int().positive(),
}).strict();

export const kycProviderCreateSchema = z.object({
  providerCode: z.string().trim().min(2).max(64)
    .regex(/^[a-z0-9][a-z0-9_-]+$/u, 'Use a lowercase provider code (e.g. simulated-kyc)'),
  environment: z.enum(['test', 'live']),
  enabled: z.boolean().optional(),
  webhookSecret: z.string().trim().min(16).max(256).optional(),
}).strict();

export const kycProviderUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  webhookSecret: z.string().trim().min(16).max(256).optional(),
  version: z.number().int().positive(),
}).strict();

/** Payload de webhook chamado pelo provedor. A assinatura HMAC cobre o corpo. */
export const kycWebhookEventSchema = z.object({
  providerEventId: z.string().trim().min(1).max(200),
  referenceId: z.string().trim().min(1).max(200),
  outcome: kycOutcomeSchema,
  occurredAt: z.string().datetime({ offset: true }),
  notes: z.string().trim().max(1_000).optional(),
}).strict();

export type KycProviderCreateInput = z.infer<typeof kycProviderCreateSchema>;
export type KycProviderUpdateInput = z.infer<typeof kycProviderUpdateSchema>;
export type KycCaseReviewInput = z.infer<typeof kycCaseReviewSchema>;
export type KycWebhookEvent = z.infer<typeof kycWebhookEventSchema>;
export interface KycStartResult {
  caseId: string;
  status: 'PENDING';
  referenceId: string;
}

export const kycStartSimulateSchema = z.object({
  outcome: z.enum(['PASSED', 'FAILED', 'REQUIRES_ACTION']).default('PASSED'),
  note: z.string().trim().max(1_000).optional(),
}).strict();

export type KycStartSimulateInput = z.infer<typeof kycStartSimulateSchema>;
