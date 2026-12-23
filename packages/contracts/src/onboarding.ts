import { z } from 'zod';

/**
 * Fluxo H — onboarding cadastral do organizador.
 *
 * O ciclo cadastral é a separação explícita entre:
 *   cadastro (registration_type, representante, documentos)
 *   validação (casos KYC e decisão interna)
 *   recebimento-authorization (conta de repasse; habilitação de repasse)
 *
 * O ciclo NÃO equivale à aprovação do cadastro: a aprovação definitiva
 * exige evidência KYC (veja kyc.ts) e a decisão administrativa auditada.
 */

export const ONBOARDING_STATUSES = [
  'INCOMPLETE', 'PENDING_VALIDATION', 'UNDER_REVIEW',
  'APPROVED', 'REJECTED', 'REQUIRES_ACTION',
] as const;
export type OnboardingStatus = typeof ONBOARDING_STATUSES[number];

export const REGISTRATION_TYPES = ['PF', 'PJ'] as const;
export type RegistrationType = typeof REGISTRATION_TYPES[number];

export const correctionStatusSchema = z.enum(['REQUESTED', 'IN_REVIEW', 'APPLIED', 'REJECTED', 'CANCELLED']);
export type CorrectionStatus = z.infer<typeof correctionStatusSchema>;

const noteText = z.string().trim().min(3).max(2_000);

export const updateRegistrationSchema = z.object({
  registrationType: z.enum(REGISTRATION_TYPES).optional(),
  representativeName: z.string().trim().min(2).max(200).optional(),
  representativeDocument: z.string().trim().min(5).max(64).optional(),
  validationNotes: z.string().trim().max(2_000).optional(),
  version: z.number().int().positive(),
}).strict().refine((value) =>
  value.registrationType !== undefined || value.representativeName !== undefined ||
  value.representativeDocument !== undefined || value.validationNotes !== undefined, {
  message: 'At least one registration field must be provided',
});

export const onboardingDecisionSchema = z.object({
  note: z.string().trim().min(3).max(2_000).optional(),
  version: z.number().int().positive(),
}).strict();

export const blockSchema = z.object({
  reason: noteText,
  version: z.number().int().positive(),
}).strict();

export const unblockSchema = z.object({
  reason: z.string().trim().min(3).max(2_000).optional(),
  version: z.number().int().positive(),
}).strict();

export const correctionRequestCreateSchema = z.object({
  reason: noteText,
}).strict();

export const correctionReviewSchema = z.object({
  approve: z.boolean(),
  note: z.string().trim().min(3).max(2_000).optional(),
  version: z.number().int().positive(),
}).strict();

export const kycReviewSchema = z.object({
  decision: z.enum(['PASSED', 'FAILED']),
  note: z.string().trim().min(3).max(2_000).optional(),
  version: z.number().int().positive(),
}).strict();

export const liveActivationSchema = z.object({
  reason: z.string().trim().min(20, 'Provide a justification of at least 20 characters'),
  version: z.number().int().positive(),
}).strict();

export type OnboardingStatusType = OnboardingStatus;
export type UpdateRegistrationInput = z.infer<typeof updateRegistrationSchema>;
export type BlockInput = z.infer<typeof blockSchema>;
export type UnblockInput = z.infer<typeof unblockSchema>;
export type CorrectionRequestCreateInput = z.infer<typeof correctionRequestCreateSchema>;
export type CorrectionReviewInput = z.infer<typeof correctionReviewSchema>;
export type KycReviewInput = z.infer<typeof kycReviewSchema>;
export type LiveActivationInput = z.infer<typeof liveActivationSchema>;

/* ---------------- Presentations ---------------- */

export interface OnboardingEventPresentation {
  id: string;
  type: string;
  actorId: string | null;
  payload: Record<string, unknown> | null;
  createdAt: string;
}

export interface CorrectionRequestPresentation {
  id: string;
  organizerId: string;
  status: CorrectionStatus;
  reason: string;
  submittedBy: string;
  reviewedBy: string | null;
  reviewNotes: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OnboardingIndicator {
  label: string;
  code: 'APTOS' | 'PENDENTES' | 'BLOQUEADOS' | 'EM_REVISAO' | 'EM_CORRECAO';
  count: number;
}

export interface OnboardingQueueItem {
  organizerId: string;
  legalName: string;
  tradeName: string | null;
  status: string;
  onboardingStatus: OnboardingStatus;
  registrationType: RegistrationType;
  kycStatus: string;
  kycReferenceId: string | null;
  accountValidated: boolean;
  payoutEnabled: boolean;
  version: number;
  createdAt: string;
}

export interface OnboardingDetail {
  organizerId: string;
  legalName: string;
  tradeName: string | null;
  status: string;
  onboardingStatus: OnboardingStatus;
  registrationType: RegistrationType;
  representativeName: string | null;
  validationNotes: string | null;
  version: number;
  isFictitious: boolean;
  kyc: KycCasePresentation | null;
  corrections: CorrectionRequestPresentation[];
  history: OnboardingEventPresentation[];
}

export interface KycCasePresentation {
  id: string;
  organizerId: string;
  providerCode: string;
  environment: 'test' | 'live';
  status: string;
  referenceId: string | null;
  manualReviewRequired: boolean;
  manualReviewBy: string | null;
  manualReviewAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface KycCaseSelfPresentation {
  id: string;
  status: string;
  environment: 'test' | 'live';
  referenceId: string | null;
  manualReviewRequired: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface KycProviderConfigPresentation {
  id: string;
  providerCode: string;
  environment: 'test' | 'live';
  enabled: boolean;
  webhookSecretConfigured: boolean;
  lastVerifiedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
