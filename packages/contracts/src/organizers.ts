import { z } from 'zod';

const optionalNote = z.string().trim().min(3).max(2_000).optional();
const dateTime = z.string().datetime({ offset: true });

export const createOrganizerSchema = z.object({
  legalName: z.string().trim().min(2).max(160),
  tradeName: z.string().trim().min(2).max(160).optional(),
  taxId: z.string().trim().min(5).max(32),
  primaryContactUserId: z.string().uuid().optional(),
  // Fluxo H — dados de registro PF/PJ (validação/cadastro são separados).
  registrationType: z.enum(['PF', 'PJ']).optional(),
  representativeName: z.string().trim().min(2).max(200).optional(),
  representativeDocument: z.string().trim().min(5).max(64).optional(),
}).strict();

export const organizerVersionSchema = z.object({
  version: z.number().int().positive(),
}).strict();

export const organizerDecisionSchema = z.object({
  note: optionalNote,
  version: z.number().int().positive(),
}).strict();

export const createContractSchema = z.object({
  contractNumber: z.string().trim().min(2).max(80),
  commercialModel: z.enum(['INTERMEDIATION', 'TICKET_SALE']),
  termsSnapshot: z.record(z.unknown()),
  validFrom: dateTime,
  validUntil: dateTime.optional(),
  fictitiousConfirmation: z.literal(true, {
    errorMap: () => ({ message: 'Only explicitly fictitious contracts are available before gates G2/G3' }),
  }),
}).strict().refine((value) => !value.validUntil || new Date(value.validUntil) > new Date(value.validFrom), {
  message: 'validUntil must be after validFrom', path: ['validUntil'],
});

export const documentRequirementSchema = z.object({
  scope: z.enum(['ORGANIZER', 'EVENT']),
  categoryCode: z.string().trim().min(2).max(80).optional(),
  documentType: z.string().trim().min(2).max(80),
  conditionJson: z.record(z.unknown()).default({}),
  conditionVersion: z.number().int().positive().default(1),
  mandatory: z.boolean().default(true),
  validFrom: dateTime.optional(),
  validUntil: dateTime.optional(),
}).strict().refine((value) => value.scope === 'EVENT' || !value.categoryCode, {
  message: 'categoryCode is only valid for EVENT requirements', path: ['categoryCode'],
}).refine((value) => !value.validFrom || !value.validUntil || new Date(value.validUntil) > new Date(value.validFrom), {
  message: 'validUntil must be after validFrom', path: ['validUntil'],
});

export const documentUploadMetadataSchema = z.object({
  requirementId: z.string().uuid().optional(),
  documentType: z.string().trim().min(2).max(80),
  validUntil: dateTime.optional(),
}).strict();

export const documentReviewSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  note: z.string().trim().min(3).max(2_000).optional(),
  version: z.number().int().positive(),
}).strict().refine((value) => value.decision === 'APPROVED' || value.note, {
  message: 'A rejection note is required', path: ['note'],
});

export type CreateOrganizerInput = z.infer<typeof createOrganizerSchema>;
export type OrganizerDecisionInput = z.infer<typeof organizerDecisionSchema>;
export type CreateContractInput = z.infer<typeof createContractSchema>;
export type DocumentRequirementInput = z.infer<typeof documentRequirementSchema>;
export type DocumentUploadMetadataInput = z.infer<typeof documentUploadMetadataSchema>;
export type DocumentReviewInput = z.infer<typeof documentReviewSchema>;
