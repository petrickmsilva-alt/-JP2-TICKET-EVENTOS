import { randomBytes } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { argon2id, hash } from 'argon2';
import type { CreateTeamInviteInput, ListTeamInvitesQuery, TeamAcceptInput } from '@jp2/contracts';
import { AuditService } from '../audit/audit.service';
import { ApiException } from '../common/api-exception';
import { conflict, forbidden, notFound, unprocessable } from '../common/domain';
import type { RequestContext } from '../common/request-context';
import { DatabaseService } from '../database/database.service';
import { AuthorizationService } from '../identity/authorization.service';
import { hashToken } from '../identity/token';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import { teamProfileByCode, teamRoleCodeFor } from './team-profiles';

const INVITE_TTL_HOURS = Number(process.env.TEAM_INVITE_TTL_HOURS ?? 168); // 7 days
const INVITE_TTL_SECONDS = INVITE_TTL_HOURS * 3600;

function inviteSecret(): { secret: string; hash: string } {
  const secret = randomBytes(32).toString('base64url');
  return { secret, hash: hashToken(secret) };
}

function invalidInvite(message?: string): never {
  throw new ApiException(HttpStatus.UNAUTHORIZED, 'INVITE_INVALID', message ?? 'The invite is invalid or no longer exists');
}

/**
 * The token embeds the invite id + the plaintext secret as the single
 * credential. The service only parses this structure (never validates the
 * secret against the stored hash) — the SECURITY DEFINER function is the
 * authority that re-validates the secret against the persisted hash. The
 * stored hash is never the caller's proof of possession.
 */
function inviteCredential(token: string): { inviteId: string; secret: string } {
  const separator = token.indexOf('.');
  if (separator <= 0) invalidInvite();
  const inviteId = token.slice(0, separator);
  const secret = token.slice(separator + 1);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuid.test(inviteId)) invalidInvite();
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) invalidInvite();
  return { inviteId, secret };
}

function effectiveStatus(invite: { status: string; expiresAt: Date }): string {
  if (invite.status === 'PENDING' && invite.expiresAt <= new Date()) return 'EXPIRED';
  return invite.status;
}

/**
 * Team management — invite, consult, status, revert/revoke, change-profile,
 * suspend/restore/revoke-access and audit history. Implemented strictly around
 * the real RBAC pipeline: profiles are explicit subsets of the permission
 * catalog, grants live as UserRole rows (never a broad master grant), and
 * every mutation is written to audit.
 *
 * The plaintext invite token is returned ONCE at creation time and is never
 * persisted, logged or included in any response afterwards — only its SHA-256
 * hash is stored. The sócio sets their own password and MFA at acceptance:
 * no fixed passwords, no invented emails, no duplicated director credentials.
 */
@Injectable()
export class TeamService {
  private readonly logger = new Logger('TeamService');

  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
  ) {}

  // ---------- Diretor-side reads ----------

  async listInvites(context: RequestContext, filter: ListTeamInvitesQuery): Promise<{ items: Array<Record<string, unknown>> }> {
    const { principal } = context;
    this.authorization.assert(principal, 'identity.users.read');
    return this.database.withPrincipal(principal, async (tx) => {
      // Effective-expiry semantics are applied in the database before the
      // limit is applied: a PENDING invite whose expiry has passed is
      // EXPIRED as far as the caller is concerned, and a status filter sees
      // exactly the effective set — never stale stored statuses.
      const now = new Date();
      const where = filter.status === 'PENDING'
        ? { status: 'PENDING', expiresAt: { gt: now } }
        : filter.status === 'EXPIRED'
          ? { OR: [{ status: 'EXPIRED' }, { status: 'PENDING', expiresAt: { lte: now } }] }
          : filter.status
            ? { status: filter.status }
            : {};
      const invites = await tx.teamInvite.findMany({
        where,
        orderBy: { createdAt: 'desc' }, take: filter.limit,
      });
      return { items: invites.map((invite) => this.publicInvite(invite)) };
    });
  }

  async getInvite(context: RequestContext, id: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'identity.users.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const invite = await tx.teamInvite.findUnique({ where: { id } });
      if (!invite) notFound();
      return this.publicInvite(invite);
    });
  }

  async getInviteHistory(context: RequestContext, id: string): Promise<{ items: Array<Record<string, unknown>> }> {
    const { principal } = context;
    this.authorization.assert(principal, 'identity.users.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const invite = await tx.teamInvite.findUnique({ where: { id } });
      if (!invite) notFound();
      const entries = await tx.$queryRaw<Array<{ id: string; action: string; entity_type: string; entity_id: string | null; actor_user_id: string; created_at: Date }>>`
        SELECT "id"::text AS "id", "action", "entity_type", "entity_id"::text AS "entity_id", "actor_user_id"::text AS "actor_user_id", "created_at"
        FROM "audit_logs"
        WHERE "entity_type" = 'team_invite' AND "entity_id" = ${id}::uuid
        ORDER BY "created_at" DESC
        LIMIT 50`;
      return { items: entries.map((entry) => ({
        id: entry.id, action: entry.action, entityType: entry.entity_type,
        entityId: entry.entity_id, actorUserId: entry.actor_user_id, createdAt: entry.created_at.toISOString(),
      })) };
    });
  }

  async listMembers(context: RequestContext, profile?: string): Promise<{ items: Array<Record<string, unknown>> }> {
    const { principal } = context;
    this.authorization.assert(principal, 'identity.users.read');
    if (profile && !teamProfileByCode(profile)) unprocessable('TEAM_PROFILE_INVALID', 'Team profile is invalid');
    return this.database.withPrincipal(principal, async (tx) => {
      const roles = await tx.role.findMany({
        where: { code: { startsWith: 'TEAM_' }, scope: 'GLOBAL' },
        select: { id: true, code: true, name: true, profileType: true, scope: true },
      });
      const roleIds = roles.map((role) => role.id);
      const userRoles = await tx.userRole.findMany({
        where: { roleId: { in: roleIds }, revokedAt: null, user: { status: 'ACTIVE' } },
        include: { role: true, user: true },
      });
      const roleById = new Map(roles.map((role) => [role.id, role]));
      const visible = userRoles.filter((userRole) => {
        if (!profile) return true;
        const role = roleById.get(userRole.roleId);
        return role?.code === teamRoleCodeFor(profile);
      });
      return { items: visible.map((userRole) => ({
        id: userRole.user.id,
        email: userRole.user.email,
        fullName: userRole.user.fullName,
        status: userRole.user.status,
        profile: this.profileFromRoleCode(userRole.role.code),
        roleCode: userRole.role.code,
        grantedAt: userRole.grantedAt.toISOString(),
        mfaEnabled: userRole.user.mfaEnabled,
        lastLoginAt: userRole.user.lastLoginAt?.toISOString() ?? null,
      })) };
    });
  }

  async listSuspendedMembers(context: RequestContext): Promise<{ items: Array<Record<string, unknown>> }> {
    const { principal } = context;
    this.authorization.assert(principal, 'identity.users.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const roles = await tx.role.findMany({ where: { code: { startsWith: 'TEAM_' } }, select: { id: true, code: true } });
      const suspended = await tx.user.findMany({
        where: {
          status: 'SUSPENDED',
          userRoles: { some: { roleId: { in: roles.map((role) => role.id) }, revokedAt: null } },
        },
        orderBy: { email: 'asc' }, take: 100,
      });
      return { items: suspended.map((user) => ({
        id: user.id, email: user.email, fullName: user.fullName, status: user.status,
      })) };
    });
  }

  // ---------- Diretor-side invites ----------

  async createInvite(context: RequestContext, input: CreateTeamInviteInput): Promise<Record<string, unknown>> {
    const { principal } = context;
    if (!principal.profileTypes.includes('MASTER_ADMIN')) {
      // Only the Diretor (MASTER_ADMIN profile) can create invites — a sócio
      // can never grant other sócios access.
      forbidden('TEAM_INVITE_FORBIDDEN', 'Only the Diretor can invite team members');
    }
    this.authorization.assert(principal, 'identity.users.manage');
    const profileDef = teamProfileByCode(input.profile);
    if (!profileDef) unprocessable('TEAM_PROFILE_INVALID', 'Team profile is invalid');

    const sessionToken = context.sessionToken;
    if (!sessionToken) throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_INVALID', 'Session is invalid, expired or revoked');
    return this.database.withPrincipal(principal, async (tx) => {
      const { secret, hash } = inviteSecret();
      const expiresAt = new Date(Date.now() + INVITE_TTL_SECONDS * 1000);

      // Provision the invite through the narrow SECURITY DEFINER function: the
      // actor is re-derived from the validated session credential (never
      // caller-supplied, never the RLS context), and the invite row — creation,
      // or the replacement of a stale pending one — is written atomically
      // inside the function. The runtime role has no INSERT privilege on
      // team_invites.
      let inviteId: string;
      try {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "jp2_commerce"."jp2_create_team_invite"(${sessionToken}, ${input.email}, ${input.profile}, ${hash}, ${expiresAt.toISOString()}::timestamptz) AS "id"
        `;
        inviteId = rows[0]?.id as string;
        if (!inviteId) throw new Error('Function returned no invite id');
      } catch (error) {
        if (error instanceof ApiException) throw error;
        this.logger.error(JSON.stringify({
          event: 'team.invite.create_failed', correlationId: context.correlationId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        }));
        const message = error instanceof Error ? error.message : '';
        if (message.includes('SESSION_INVALID')) {
          throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_INVALID', 'Session is invalid, expired or revoked');
        }
        if (message.includes('INVITE_ACCOUNT_EXISTS')) {
          conflict('INVITE_ACCOUNT_EXISTS', 'An account already exists for this email — the flow cannot create an invite for it');
        }
        if (message.includes('INVITE_ALREADY_PENDING')) {
          conflict('INVITE_ALREADY_PENDING', 'An invite for this email is already pending');
        }
        if (message.includes('INVALID_TEAM_INVITE')) {
          unprocessable('TEAM_INVITE_INVALID', 'Team invite input is invalid');
        }
        if (message.includes('FORBIDDEN')) {
          forbidden('TEAM_INVITE_FORBIDDEN', 'Only the Diretor can create invites');
        }
        throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, 'TEAM_INVITE_FAILED', 'The invite could not be created');
      }

      const invite = await tx.teamInvite.findUnique({ where: { id: inviteId } });
      if (!invite) throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, 'TEAM_INVITE_FAILED', 'The invite could not be created');
      await this.audit.record(tx, principal, {
        action: 'team.invite.created', entityType: 'team_invite', entityId: invite.id,
        after: { email: invite.email, profile: invite.profile, expiresAt: invite.expiresAt.toISOString() },
        correlationId: context.correlationId,
      });
      return {
        invite: this.publicInvite(invite),
        token: `${invite.id}.${secret}`,
        ttlHours: INVITE_TTL_HOURS,
        deliveryNote: 'The invite token is returned once and never stored. It must be delivered to the sócio out-of-band (handover or another trusted channel); it is not logged or e-mailed by this service.',
      };
    });
  }

  async revokeInvite(context: RequestContext, id: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'identity.users.manage');
    if (!principal.profileTypes.includes('MASTER_ADMIN')) {
      forbidden('TEAM_INVITE_FORBIDDEN', 'Only the Diretor can revoke team invites');
    }
    const sessionToken = context.sessionToken;
    if (!sessionToken) throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_INVALID', 'Session is invalid, expired or revoked');
    return this.database.withPrincipal(principal, async (tx) => {
      // Conditional revocation: the runtime role has no UPDATE privilege on
      // team_invites, so the revocation goes through the SECURITY DEFINER
      // function, which revokes only while the invite is still PENDING at
      // write time. If acceptance won the race, the function reports
      // INVITE_NOT_PENDING and the caller reports a conflict — never a false
      // success.
      try {
        await tx.$queryRaw`
          SELECT "jp2_commerce"."jp2_revoke_team_invite"(${sessionToken}, ${id}::uuid) AS "id"
        `;
      } catch (error) {
        if (error instanceof ApiException) throw error;
        this.logger.error(JSON.stringify({
          event: 'team.invite.revoke_failed', correlationId: context.correlationId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        }));
        const message = error instanceof Error ? error.message : '';
        if (message.includes('SESSION_INVALID')) {
          throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_INVALID', 'Session is invalid, expired or revoked');
        }
        if (message.includes('INVITE_NOT_FOUND')) notFound();
        if (message.includes('INVITE_NOT_PENDING')) conflict('INVITE_NOT_PENDING', 'Only pending invites can be revoked');
        if (message.includes('FORBIDDEN')) forbidden('TEAM_INVITE_FORBIDDEN', 'Only the Diretor can revoke team invites');
        throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, 'TEAM_INVITE_FAILED', 'The invite could not be revoked');
      }

      const revoked = await tx.teamInvite.findUnique({ where: { id } });
      if (!revoked) throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, 'TEAM_INVITE_FAILED', 'The invite could not be revoked');
      await this.audit.record(tx, principal, {
        action: 'team.invite.revoked', entityType: 'team_invite', entityId: revoked.id,
        after: { status: 'REVOKED' }, correlationId: context.correlationId,
      });
      return this.publicInvite(revoked);
    });
  }

  // ---------- Accept (public, no session) ----------

  async acceptInvite(metadata: { ip: string; correlationId: string }, input: TeamAcceptInput): Promise<Record<string, unknown>> {
    await this.rateLimit.consume(`team:accept:ip:${metadata.ip}`, 10, 60 * 60);
    // The token is the credential — the runtime only parses its structure. The
    // secret is passed to the function, which re-validates it against the
    // stored hash. The stored hash is never the caller's proof of possession.
    const { inviteId, secret } = inviteCredential(input.token);

    const passwordHash = await hash(input.password, {
      type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1,
    });

    // Never echo whether a token exists — the 401 is generic.
    return this.database.withAnonymous(async (tx) => {
      // Provision atomically through the narrow SECURITY DEFINER function: it
      // re-derives and re-validates the invite (the credential), validates the
      // invite secret against the persisted hash, checks the account does not
      // already exist and inserts the user row + its single team grant —
      // nothing else is trusted.
      let userId: string;
      try {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "jp2_commerce"."jp2_register_team_member"(${inviteId}::uuid, ${secret}, ${input.fullName}, ${passwordHash}) AS "id"
        `;
        userId = rows[0]?.id as string;
        if (!userId) throw new Error('Function returned no user id');
      } catch (error) {
        if (error instanceof ApiException) throw error;
        this.logger.error(JSON.stringify({
          event: 'team.invite.accept_failed', correlationId: metadata.correlationId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        }));
        const message = error instanceof Error ? error.message : '';
        if (message.includes('INVITE_INVALID')) {
          throw new ApiException(HttpStatus.UNAUTHORIZED, 'INVITE_INVALID', 'The invite is invalid or no longer exists');
        }
        if (message.includes('INVITE_EXPIRED')) {
          throw new ApiException(HttpStatus.GONE, 'INVITE_EXPIRED', 'This invite has expired');
        }
        if (message.includes('INVITE_ALREADY_USED')) {
          throw new ApiException(HttpStatus.CONFLICT, 'INVITE_ALREADY_USED', 'This invite has already been accepted or revoked');
        }
        if (message.includes('INVITE_ACCOUNT_EXISTS')) {
          throw new ApiException(HttpStatus.CONFLICT, 'INVITE_ACCOUNT_EXISTS', 'An account already exists for this email — no invite can be accepted');
        }
        if (message.includes('INVALID_TEAM_MEMBER_REGISTRATION')) {
          throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, 'TEAM_INVITE_INVALID', 'Team invite input is invalid');
        }
        if (message.includes('TEAM_PROFILE_ROLE_NOT_CONFIGURED')) {
          throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, 'TEAM_PROFILE_ROLE_MISSING', 'The team role is missing — run the database seed');
        }
        throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, 'TEAM_PROVISION_FAILED', 'The sócio could not be provisioned');
      }

      // The invite row is already consumed (status ACCEPTED) by the registration
      // function — no caller UPDATE privilege exists on team_invites.
      const invite = await tx.teamInvite.findUnique({ where: { id: inviteId } });
      if (!invite) throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, 'TEAM_PROVISION_FAILED', 'The identity could not be provisioned');

      // Manual audit insert — the actor is the accepted user (mirrors the register flow).
      // The acceptance is correlated with the invitation itself so invite
      // history can retrieve it.
      await tx.$queryRaw`SELECT set_config('app.user_id', ${userId}, true)`;
      await tx.$executeRaw`
        INSERT INTO "audit_logs" (
          "id", "actor_user_id", "organizer_id", "action", "entity_type", "entity_id", "correlation_id"
        ) VALUES (
          gen_random_uuid(), ${userId}::uuid, NULL, 'team.invite.accepted',
          'team_invite', ${invite.id}::uuid, ${metadata.correlationId}::uuid
        )`;

      return {
        id: userId,
        email: invite.email,
        profile: invite.profile,
        mustChangePassword: false,
        mfaRequired: true,
      };
    });
  }

  // ---------- Diretor-side member actions ----------

  async suspendMember(context: RequestContext, userId: string, reason: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'identity.users.manage');
    if (!principal.profileTypes.includes('MASTER_ADMIN')) {
      forbidden('TEAM_MEMBER_FORBIDDEN', 'Only the Diretor can suspend team members');
    }
    if (principal.id === userId) forbidden('SELF_ACTION_DENIED', 'Self-action is forbidden');
    const sessionToken = context.sessionToken;
    if (!sessionToken) throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_INVALID', 'Session is invalid, expired or revoked');
    return this.database.withPrincipal(principal, async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) notFound();
      await this.assertTeamMemberInTransaction(tx, userId);
      if (user.status === 'SUSPENDED') conflict('TEAM_ALREADY_SUSPENDED', 'This member is already suspended');
      if (user.status !== 'ACTIVE') conflict('TEAM_LIFECYCLE_CONFLICT', 'This member is not active');
      await this.teamFunction('SUSPEND', () => tx.$queryRaw`SELECT "jp2_commerce"."jp2_team_member_suspend"(${sessionToken}, ${userId}::uuid) AS status`);
      await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.record(tx, principal, {
        action: 'team.access.suspended', entityType: 'user', entityId: userId,
        after: { status: 'SUSPENDED', reason }, correlationId: context.correlationId,
      });
      return { id: user.id, status: 'SUSPENDED' };
    });
  }

  async revokeAccess(context: RequestContext, userId: string, reason: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'identity.users.manage');
    if (!principal.profileTypes.includes('MASTER_ADMIN')) {
      forbidden('TEAM_MEMBER_FORBIDDEN', 'Only the Diretor can revoke team access');
    }
    if (principal.id === userId) forbidden('SELF_ACTION_DENIED', 'Self-action is forbidden');
    const sessionToken = context.sessionToken;
    if (!sessionToken) throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_INVALID', 'Session is invalid, expired or revoked');
    return this.database.withPrincipal(principal, async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) notFound();
      await this.assertTeamMemberInTransaction(tx, userId);
      if (user.status !== 'ACTIVE' && user.status !== 'SUSPENDED') {
        conflict('TEAM_ACCESS_ALREADY_REVOKED', 'This member has no active team access');
      }
      const rows = await this.teamFunction('REVOKE', () => tx.$queryRaw<Array<{ status: number }>>`SELECT "jp2_commerce"."jp2_team_member_revoke"(${sessionToken}, ${userId}::uuid) AS status`) as Array<{ status: number }>;
      const revoked = rows[0]?.status ?? 0;
      if (revoked === 0) conflict('TEAM_ACCESS_ALREADY_REVOKED', 'This member already has no active team access');
      await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.record(tx, principal, {
        action: 'team.access.revoked', entityType: 'user', entityId: userId,
        after: { status: 'REVOKED', reason }, correlationId: context.correlationId,
      });
      return { id: user.id, status: 'REVOKED' };
    });
  }

  async restoreMember(context: RequestContext, userId: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'identity.users.manage');
    if (!principal.profileTypes.includes('MASTER_ADMIN')) {
      forbidden('TEAM_MEMBER_FORBIDDEN', 'Only the Diretor can restore team access');
    }
    if (principal.id === userId) forbidden('SELF_ACTION_DENIED', 'Self-action is forbidden');
    const sessionToken = context.sessionToken;
    if (!sessionToken) throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_INVALID', 'Session is invalid, expired or revoked');
    return this.database.withPrincipal(principal, async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) notFound();
      await this.assertTeamMemberInTransaction(tx, userId);
      if (user.status !== 'SUSPENDED') conflict('TEAM_NOT_SUSPENDED', 'Only suspended members can be restored');
      await this.teamFunction('RESTORE', () => tx.$queryRaw`SELECT "jp2_commerce"."jp2_team_member_restore"(${sessionToken}, ${userId}::uuid) AS status`);
      await this.audit.record(tx, principal, {
        action: 'team.access.restored', entityType: 'user', entityId: userId,
        after: { status: 'ACTIVE' }, correlationId: context.correlationId,
      });
      return { id: user.id, status: 'ACTIVE' };
    });
  }

  async changeProfile(context: RequestContext, userId: string, profile: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'identity.users.manage');
    if (!principal.profileTypes.includes('MASTER_ADMIN')) {
      forbidden('TEAM_MEMBER_FORBIDDEN', 'Only the Diretor can change a team member profile');
    }
    if (principal.id === userId) forbidden('SELF_ACTION_DENIED', 'Self-action is forbidden');
    const profileDef = teamProfileByCode(profile);
    if (!profileDef) unprocessable('TEAM_PROFILE_INVALID', 'Team profile is invalid');
    const sessionToken = context.sessionToken;
    if (!sessionToken) throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_INVALID', 'Session is invalid, expired or revoked');
    return this.database.withPrincipal(principal, async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) notFound();
      await this.assertTeamMemberInTransaction(tx, userId);
      if (user.status !== 'ACTIVE') conflict('TEAM_ACCESS_NOT_ACTIVE', 'Changing a profile is only available to active members');
      const rows = await this.teamFunction('CHANGE_PROFILE', () => tx.$queryRaw<Array<{ status: string }>>`SELECT "jp2_commerce"."jp2_team_member_change_profile"(${sessionToken}, ${userId}::uuid, ${profile}) AS status`) as Array<{ status: string }>;
      const roleCode = rows[0]?.status;
      await this.audit.record(tx, principal, {
        action: 'team.access.profile.changed', entityType: 'user', entityId: userId,
        after: { profile }, correlationId: context.correlationId,
      });
      return { id: user.id, profile, roleCode };
    });
  }

  /**
   * Runs a SECURITY DEFINER identity function and maps its failures to
   * service-level errors. The function re-derives the actor and the subject;
   * it only ever touches identity-table mutations, never the caller's input
   * beyond the minimal identity facts the service already validated.
   */
  private async teamFunction<T>(label: string, operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      this.logger.error(JSON.stringify({
        event: 'team.function.failed', label,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      }));
      const message = error instanceof Error ? error.message : '';
      if (message.includes('SESSION_INVALID')) {
        throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_INVALID', 'Session is invalid, expired or revoked');
      }
      if (message.includes('TEAM_NOT_A_MEMBER')) conflict('TEAM_NOT_A_MEMBER', 'This user is not a team member');
      if (message.includes('USER_NOT_FOUND')) notFound();
      if (message.includes('INVALID_PROFILE')) unprocessable('TEAM_PROFILE_INVALID', 'Team profile is invalid');
      if (message.includes('INVALID_STATUS_TRANSITION')) conflict('TEAM_LIFECYCLE_CONFLICT', 'The requested status transition is not allowed');
      if (message.includes('TEAM_PROFILE_ROLE_NOT_CONFIGURED')) {
        throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, 'TEAM_PROFILE_ROLE_MISSING', 'The team role is missing — run the database seed');
      }
      if (message.includes('FORBIDDEN')) forbidden('TEAM_MEMBER_FORBIDDEN', 'Only the Diretor can do this');
      throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, 'TEAM_LIFECYCLE_FAILED', 'The team action could not be completed');
    }
  }

  // ---------- helpers ----------

  private publicInvite(invite: {
    id: string; email: string; profile: string; status: string; expiresAt: Date;
    createdAt: Date; acceptedAt: Date | null; revokedAt: Date | null; invitedById: string;
  }): Record<string, unknown> {
    return {
      id: invite.id,
      email: invite.email,
      profile: invite.profile,
      status: effectiveStatus(invite),
      expiresAt: invite.expiresAt.toISOString(),
      createdAt: invite.createdAt.toISOString(),
      acceptedAt: invite.acceptedAt?.toISOString() ?? null,
      revokedAt: invite.revokedAt?.toISOString() ?? null,
      invitedById: invite.invitedById,
    };
  }

  /** Only sócios granted through the team module can be suspended/revoked. */
  /** Only sócios granted through the team module can be suspended/revoked. */
  private async assertTeamMemberInTransaction(tx: import('@jp2/database').Prisma.TransactionClient, userId: string): Promise<void> {
    const teamRole = await tx.userRole.findFirst({
      where: { userId, revokedAt: null, role: { code: { startsWith: 'TEAM_' } } },
      include: { role: true },
    });
    if (!teamRole) conflict('TEAM_NOT_A_MEMBER', 'This user is not a team member');
  }

  private profileFromRoleCode(roleCode: string): string | null {
    const match = roleCode.match(/^TEAM_(.+)$/);
    if (!match) return null;
    const candidate = match[1] ?? null;
    return candidate && teamProfileByCode(candidate) ? candidate : null;
  }
}
