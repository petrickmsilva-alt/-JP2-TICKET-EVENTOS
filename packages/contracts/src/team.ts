import { z } from 'zod';

/**
 * Team invite — a single-use, expiring invite that grants a sócio an explicit
 * per-user permission profile composed from the real permission catalog.
 * The PLAINTEXT token is returned once at creation time and never persisted,
 * logged, or included in any response afterwards.
 */

export const teamProfileSchema = z.enum([
  'OPERACIONAL',
  'FINANCEIRO',
  'EVENTOS',
  'ORGANIZADORES',
  'MARKETING_CRM',
  'CONSULTA',
]);

export const teamInviteStatusSchema = z.enum(['PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED']);

export const createTeamInviteSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  profile: teamProfileSchema,
}).strict();

export const listTeamInvitesQuerySchema = z.object({
  status: teamInviteStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

export const teamAcceptSchema = z.object({
  token: z.string().min(32).max(256),
  // The acceptance function validates names against 120 characters — the
  // contract validates at the same limit, never looser.
  fullName: z.string().trim().min(2).max(120),
  password: z.string().min(12).max(128),
}).strict();

export const teamInvitePublicSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  profile: teamProfileSchema,
  status: teamInviteStatusSchema,
  expiresAt: z.string().datetime({ offset: true }),
  createdAt: z.string().datetime({ offset: true }),
  acceptedAt: z.string().datetime({ offset: true }).nullable(),
  revokedAt: z.string().datetime({ offset: true }).nullable(),
  invitedById: z.string().uuid(),
});

/** Response of the invites list — never carries the token or its hash. */
export type TeamInvitePublic = z.infer<typeof teamInvitePublicSchema>;

export type CreateTeamInviteInput = z.infer<typeof createTeamInviteSchema>;
export type ListTeamInvitesQuery = z.infer<typeof listTeamInvitesQuerySchema>;
export type TeamAcceptInput = z.infer<typeof teamAcceptSchema>;
