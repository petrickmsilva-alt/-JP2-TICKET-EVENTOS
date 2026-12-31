import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(12).max(128),
  mfaCode: z.string().regex(/^\d{6}$/).optional(),
}).strict();

export const mfaCodeSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
}).strict();

export const refreshSchema = z.object({}).strict();

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(12).max(128),
  newPassword: z.string().min(12).max(128),
}).strict();

export const sessionResponseSchema = z.object({
  user: z.object({
    id: z.string().uuid(),
    email: z.string().email(),
    fullName: z.string(),
    profileTypes: z.array(z.string()),
    organizerIds: z.array(z.string().uuid()),
    mfaEnabled: z.boolean(),
    mfaVerified: z.boolean(),
  }),
  permissions: z.array(z.string()),
  roles: z.array(z.object({
    code: z.string(),
    profileType: z.string(),
    scope: z.enum(['GLOBAL', 'ORGANIZER']),
    organizerId: z.string().uuid().nullable(),
  })),
  mfaRequired: z.boolean(),
  mfaEnrollmentRequired: z.boolean(),
  passwordChangeRequired: z.boolean(),
  expiresAt: z.string().datetime({ offset: true }),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type MfaCodeInput = z.infer<typeof mfaCodeSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type SessionResponse = z.infer<typeof sessionResponseSchema>;

// ---------------- Password recovery (Mission — RECUPERAÇÃO DA SENHA) ----------------

export const passwordRecoveryVerifySchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  code: z.string().regex(/^\d{6}$/),
}).strict();

export const passwordRecoveryCompleteSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  // Exact format the recovery issuer produces: 32 random bytes base64url —
  // 43 chars — the same shape the SECURITY DEFINER functions validate.
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  newPassword: z.string().min(12).max(128),
  newPasswordConfirmation: z.string().min(12).max(128),
}).strict().refine((value) => value.newPassword === value.newPasswordConfirmation, {
  path: ['newPasswordConfirmation'],
  message: 'As senhas não coincidem',
});

export type PasswordRecoveryVerifyInput = z.infer<typeof passwordRecoveryVerifySchema>;
export type PasswordRecoveryCompleteInput = z.infer<typeof passwordRecoveryCompleteSchema>;

export interface PasswordRecoveryVerifyResponse {
  ok: true;
  token: string;
  expiresAt: string;
}

export interface PasswordRecoveryCompleteResponse {
  recoveryCompleted: true;
}
