import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { argon2id, hash, verify } from 'argon2';
import { registerBuyerSchema, changePasswordSchema, type ChangePasswordInput, type LoginInput, type RegisterBuyerInput, type SessionResponse } from '@jp2/contracts';
import { FieldCrypto, Prisma } from '@jp2/database';
import { hasGlobalMasterAdminGrant } from './master-authorization';
import { profileTypes, type ProfileType, type RoleScope } from '@jp2/permissions';
import { AuditService } from '../audit/audit.service';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import { createCsrfToken, createOpaqueToken, hashToken, parseOpaqueToken, safeEqual } from './token';
import { matchTotp, generateTotpSecret, provisioningUri } from './totp';
import { toSessionResponse, type Principal, type PrincipalRole } from './principal';

interface SessionRecord {
  id: string;
  refreshTokenHash: string;
  csrfTokenHash: string;
  mfaVerifiedAt: Date | null;
  expiresAt: Date;
  revokedAt: Date | null;
  lastSeenAt: Date | null;
  user: {
    id: string;
    email: string;
    fullName: string;
    status: string;
    mfaEnabled: boolean;
    mustChangePassword: boolean;
    userRoles: Array<{
      organizerId: string | null;
      role: {
        code: string;
        profileType: string;
        scope: string;
        permissions: Array<{ permission: { code: string } }>;
      };
    }>;
  };
}

interface CreatedSession {
  token: string;
  csrfToken: string;
  sessionId: string;
}

export interface AuthResult {
  session: SessionResponse;
  token: string;
  csrfToken: string;
}

interface RequestMetadata {
  correlationId: string;
  ip: string;
  userAgent: string | null;
}

const sessionInclude = {
  user: {
    include: {
      userRoles: {
        where: { revokedAt: null },
        include: { role: { include: { permissions: { include: { permission: true } } } } },
      },
    },
  },
} satisfies Prisma.SessionInclude;

let dummyHashPromise: Promise<string> | undefined;
function dummyHash(): Promise<string> {
  dummyHashPromise ??= hash('JP2 dummy password not a credential', {
    type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1,
  });
  return dummyHashPromise;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger('AuthService');
  private readonly crypto: FieldCrypto;

  constructor(
    private readonly database: DatabaseService,
    private readonly rateLimit: RateLimitService,
    private readonly audit: AuditService,
  ) {
    const key = process.env.AUTH_ENCRYPTION_KEY;
    if (!key) throw new Error('AUTH_ENCRYPTION_KEY is required');
    this.crypto = new FieldCrypto(key);
  }

  async resolvePrincipal(token: string): Promise<Principal> {
    const parsed = parseOpaqueToken(token);
    if (!parsed) this.unauthorized();
    const record = await this.database.withAnonymous((tx) => tx.session.findUnique({
      where: { id: parsed.id }, include: sessionInclude,
    })) as SessionRecord | null;
    if (!record || record.revokedAt || record.expiresAt <= new Date()
      || record.user.status !== 'ACTIVE'
      || !safeEqual(record.refreshTokenHash, hashToken(parsed.secret))) {
      this.unauthorized();
    }
    if (!record.lastSeenAt || Date.now() - record.lastSeenAt.getTime() > 60_000) {
      await this.database.withAnonymous((tx) => tx.session.update({
        where: { id: record.id }, data: { lastSeenAt: new Date() },
      }));
    }
    return this.buildPrincipal(record);
  }

  async register(input: RegisterBuyerInput, metadata: RequestMetadata): Promise<{ id: string; email: string; status: string }> {
    const parsed = registerBuyerSchema.parse(input);
    if (process.env.HOMOLOGACAO_MODE === 'true') {
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'REAL_WORKFLOW_LOCKED', 'Buyer registration is disabled in the homologação read-only');
    }
    await this.rateLimit.consume(`register:ip:${metadata.ip}`, 10, 60 * 60);
    const passwordHash = await hash(parsed.password, {
      type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1,
    });
    try {
      return await this.database.withSystem(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "jp2_commerce"."jp2_register_buyer"(${parsed.email}, ${parsed.email}, ${parsed.fullName}, ${passwordHash}) AS "id"
        `;
        const user = rows[0];
        if (!user) throw new Error('Buyer registration did not return a user ID');
        await tx.$queryRaw`SELECT set_config('app.user_id', ${user.id}, true)`;
        await tx.$executeRaw`
          INSERT INTO "audit_logs" (
            "id", "actor_user_id", "organizer_id", "action", "entity_type", "entity_id", "correlation_id"
          ) VALUES (
            gen_random_uuid(), ${user.id}::uuid, NULL, 'identity.buyer.registered',
            'user', ${user.id}::uuid, ${metadata.correlationId}::uuid
          )
        `;
        return { id: user.id, email: parsed.email, status: 'ACTIVE' };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ApiException(HttpStatus.CONFLICT, 'EMAIL_ALREADY_REGISTERED', 'This email is already registered');
      }
      throw error;
    }
  }

  async login(input: LoginInput, metadata: RequestMetadata): Promise<AuthResult> {
    await this.rateLimit.consume(`login:ip:${metadata.ip}`, 30, 15 * 60);
    await this.rateLimit.consume(`login:account:${input.email}`, 5, 15 * 60);
    const created = await this.database.withAnonymous(async (tx) => {
      const user = await tx.user.findUnique({
        where: { emailNormalized: input.email },
        include: {
          mfaEnrollments: { where: { status: 'ACTIVE', revokedAt: null }, take: 1 },
          userRoles: { where: { revokedAt: null }, include: { role: true } },
        },
      });
      const passwordDigest = user?.passwordHash ?? await dummyHash();
      const passwordValid = await verify(passwordDigest, input.password).catch(() => false);
      if (!user || !passwordValid || user.status !== 'ACTIVE') {
        this.logger.warn(JSON.stringify({ event: 'auth.login_failed', correlationId: metadata.correlationId }));
        this.unauthorized('INVALID_CREDENTIALS', 'Invalid credentials');
      }

      // Homologação: the MASTER principal must be grounded in the live, active,
      // GLOBAL MASTER_ADMIN grant — never an email configured as an
      // environment variable. A common user, an organizer-scoped grant or a
      // revoked MASTER link all resolve here, not at the email comparison.
      if (process.env.HOMOLOGACAO_MODE === 'true'
        && !hasGlobalMasterAdminGrant(user.userRoles.map((userRole) => ({
          profileType: userRole.role.profileType,
          scope: userRole.role.scope,
          organizerId: userRole.organizerId,
          revokedAt: userRole.revokedAt,
        })))) {
        this.logger.warn(JSON.stringify({ event: 'auth.homologacao_master_denied', correlationId: metadata.correlationId }));
        this.unauthorized('INVALID_CREDENTIALS', 'Invalid credentials');
      }

      const activeMfa = user.mfaEnrollments[0];
      if (user.mfaEnabled !== Boolean(activeMfa)) {
        throw new ApiException(HttpStatus.CONFLICT, 'MFA_ENROLLMENT_INVALID', 'MFA enrollment is inconsistent; contact an administrator');
      }
      let mfaVerifiedAt: Date | null = null;
      if (input.mfaCode) {
        if (!activeMfa) this.unauthorized('MFA_INVALID', 'MFA code is invalid');
        const secret = this.crypto.decrypt(activeMfa.secretEncrypted);
        const step = matchTotp(secret, input.mfaCode);
        if (step === null || !await this.consumeTotpStep(tx, activeMfa.id, 'ACTIVE', step)) {
          this.unauthorized('MFA_INVALID', 'MFA code is invalid or was already used');
        }
        mfaVerifiedAt = new Date();
      }

      const session = await this.createSession(tx, user.id, mfaVerifiedAt, metadata);
      await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      await tx.$queryRaw`SELECT set_config('app.user_id', ${user.id}, true)`;
      await tx.$executeRaw`
        INSERT INTO "audit_logs" (
          "id", "actor_user_id", "organizer_id", "action", "entity_type", "entity_id", "correlation_id"
        ) VALUES (
          gen_random_uuid(), ${user.id}, NULL,
          ${mfaVerifiedAt ? 'identity.login.succeeded' : 'identity.login.password_verified'},
          'session', ${session.sessionId}, ${metadata.correlationId}
        )`;
      // An MFA-verified login establishes a newly verified session — the same
      // team evidence the enroll/verify paths record, never skipped: a sócio
      // whose session becomes MFA-verified here must be audited as such.
      if (mfaVerifiedAt) {
        await this.recordTeamMfaEvidence(tx, user.id, metadata.correlationId, mfaVerifiedAt);
      }
      return session;
    });
    const principal = await this.resolvePrincipal(created.token);
    return { session: toSessionResponse(principal), token: created.token, csrfToken: created.csrfToken };
  }

  session(principal: Principal): SessionResponse {
    return toSessionResponse(principal);
  }

  async refresh(principal: Principal, metadata: RequestMetadata): Promise<AuthResult> {
    const created = await this.database.withPrincipal(principal, async (tx) => {
      await tx.session.update({ where: { id: principal.sessionId }, data: { revokedAt: new Date() } });
      const session = await this.createSession(tx, principal.id, principal.mfaVerifiedAt, metadata);
      await this.audit.record(tx, principal, {
        action: 'identity.session.rotated', entityType: 'session', entityId: session.sessionId,
        before: { sessionId: principal.sessionId }, after: { sessionId: session.sessionId },
        correlationId: metadata.correlationId,
      });
      return session;
    });
    const nextPrincipal = await this.resolvePrincipal(created.token);
    return { session: toSessionResponse(nextPrincipal), token: created.token, csrfToken: created.csrfToken };
  }

  async logout(principal: Principal, correlationId: string): Promise<void> {
    await this.database.withPrincipal(principal, async (tx) => {
      await tx.session.update({ where: { id: principal.sessionId }, data: { revokedAt: new Date() } });
      await this.audit.record(tx, principal, {
        action: 'identity.session.revoked', entityType: 'session', entityId: principal.sessionId,
        correlationId,
      });
    });
  }

  async enroll(principal: Principal, correlationId: string): Promise<{ provisioningUri: string }> {
    if (principal.mfaEnabled && !principal.mfaVerifiedAt) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'MFA_REQUIRED', 'Verify the current MFA before replacing it');
    }
    const secret = generateTotpSecret();
    await this.database.withPrincipal(principal, async (tx) => {
      await tx.mfaEnrollment.updateMany({
        where: { userId: principal.id, status: 'PENDING', revokedAt: null },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      await tx.mfaEnrollment.create({ data: {
        userId: principal.id, method: 'TOTP', secretEncrypted: this.crypto.encrypt(secret), status: 'PENDING',
      } });
      await this.audit.record(tx, principal, {
        action: 'identity.mfa.enrollment_started', entityType: 'user', entityId: principal.id, correlationId,
      });
      const teamRoleCode = await this.teamRoleCode(tx, principal.id);
      if (teamRoleCode) {
        await this.audit.record(tx, principal, {
          action: 'team.mfa.setup_started', entityType: 'user', entityId: principal.id,
          after: { roleCode: teamRoleCode }, correlationId,
        });
      }
    });
    return { provisioningUri: provisioningUri(principal.email, secret) };
  }

  async confirmMfa(principal: Principal, code: string, correlationId: string): Promise<SessionResponse> {
    await this.rateLimit.consume(`mfa:${principal.id}`, 5, 10 * 60);
    try {
      return await this.database.withPrincipal(principal, async (tx) => {
        const enrollment = await tx.mfaEnrollment.findFirst({
          where: { userId: principal.id, status: 'PENDING', revokedAt: null }, orderBy: { createdAt: 'desc' },
        });
        if (!enrollment) {
          throw new ApiException(HttpStatus.CONFLICT, 'MFA_ENROLLMENT_REQUIRED', 'Start MFA enrollment first');
        }
        const step = matchTotp(this.crypto.decrypt(enrollment.secretEncrypted), code);
        if (step === null || !await this.consumeTotpStep(tx, enrollment.id, 'PENDING', step)) {
          this.unauthorized('MFA_INVALID', 'MFA code is invalid or was already used');
        }
        const now = new Date();
        await tx.user.update({ where: { id: principal.id }, data: { mfaEnabled: true } });
        await tx.session.update({ where: { id: principal.sessionId }, data: { mfaVerifiedAt: now } });
        await this.audit.record(tx, principal, {
          action: 'identity.mfa.enabled', entityType: 'user', entityId: principal.id, correlationId,
        });
        await this.recordTeamMfaEvidence(tx, principal.id, correlationId, now);
        return toSessionResponse({ ...principal, mfaEnabled: true, mfaVerifiedAt: now });
      });
    } catch (error) {
      await this.audit.recordDenial(principal, {
        action: 'identity.mfa.confirm', entityType: 'user', entityId: principal.id, correlationId,
      });
      throw error;
    }
  }

  async verifyMfa(principal: Principal, code: string, correlationId: string): Promise<SessionResponse> {
    await this.rateLimit.consume(`mfa:${principal.id}`, 5, 10 * 60);
    try {
      return await this.database.withPrincipal(principal, async (tx) => {
        const enrollment = await tx.mfaEnrollment.findFirst({
          where: { userId: principal.id, status: 'ACTIVE', revokedAt: null }, orderBy: { createdAt: 'desc' },
        });
        if (!enrollment) {
          throw new ApiException(HttpStatus.CONFLICT, 'MFA_ENROLLMENT_REQUIRED', 'Enroll MFA first');
        }
        const step = matchTotp(this.crypto.decrypt(enrollment.secretEncrypted), code);
        if (step === null || !await this.consumeTotpStep(tx, enrollment.id, 'ACTIVE', step)) {
          this.unauthorized('MFA_INVALID', 'MFA code is invalid or was already used');
        }
        const now = new Date();
        await tx.session.update({ where: { id: principal.sessionId }, data: { mfaVerifiedAt: now } });
        await this.audit.record(tx, principal, {
          action: 'identity.mfa.verified', entityType: 'session', entityId: principal.sessionId, correlationId,
        });
        await this.recordTeamMfaEvidence(tx, principal.id, correlationId, now);
        return toSessionResponse({ ...principal, mfaVerifiedAt: now });
      });
    } catch (error) {
      await this.audit.recordDenial(principal, {
        action: 'identity.mfa.verify', entityType: 'user', entityId: principal.id, correlationId,
      });
      throw error;
    }
  }

  async changePassword(principal: Principal, input: ChangePasswordInput, metadata: { correlationId: string }): Promise<void> {
    await this.rateLimit.consume(`password:${principal.id}`, 5, 10 * 60);
    const parsed = changePasswordSchema.parse(input);
    if (parsed.newPassword === parsed.currentPassword) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'NEW_PASSWORD_SAME_AS_CURRENT', 'Choose a new password different from the current one');
    }
    const digest = await hash(parsed.newPassword, {
      type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1,
    });
    await this.database.withPrincipal(principal, async (tx) => {
      const user = await tx.user.findUnique({ where: { id: principal.id } });
      if (!user || !user.passwordHash) {
        throw new ApiException(HttpStatus.UNAUTHORIZED, 'INVALID_CURRENT_PASSWORD', 'Current password is invalid');
      }
      const matches = await verify(user.passwordHash, parsed.currentPassword).catch(() => false);
      if (!matches) {
        throw new ApiException(HttpStatus.UNAUTHORIZED, 'INVALID_CURRENT_PASSWORD', 'Current password is invalid');
      }
      // Privileged write: the runtime role cannot update users.password_hash
      // directly; the SECURITY DEFINER function re-derives the identity from the
      // RLS context and revokes every session under the former credential.
      await tx.$queryRaw`SELECT "jp2_commerce"."jp2_change_password"(${principal.id}, ${digest}) AS id`;
      await this.audit.record(tx, principal, {
        action: 'identity.password.changed',
        entityType: 'user',
        entityId: principal.id,
        before: { mustChangePassword: principal.mustChangePassword },
        after: { mustChangePassword: false },
        correlationId: metadata.correlationId,
      });
    });
  }


  /**
   * Every path that establishes a newly MFA-verified session — MFA enrollment,
   * MFA verification and a login that carried an MFA code — records the same
   * team evidence: completion of the team MFA step and effective activation of
   * the sócio's access. This is the single source of that evidence so it is
   * never skipped for a session that reached verified MFA. Silent no-op for
   * non-team members so master/buyer flows are untouched. The principal is
   * only used for its id (identity is the fact that matters), so the helper
   * works in both principal-scoped and anonymous transactions.
   */
  private async recordTeamMfaEvidence(
    tx: import('@jp2/database').Prisma.TransactionClient,
    principalId: string,
    correlationId: string,
    mfaVerifiedAt: Date,
  ): Promise<void> {
    const teamRoleCode = await this.teamRoleCode(tx, principalId);
    if (!teamRoleCode) return;
    const principal = { id: principalId } as Principal;
    for (const action of ['team.mfa.completed', 'team.access.activated'] as const) {
      await this.audit.record(tx, principal, {
        action,
        entityType: 'user' as const,
        entityId: principalId,
        after: { roleCode: teamRoleCode, mfaVerifiedAt: mfaVerifiedAt.toISOString() },
        correlationId,
      });
    }
  }

  private async teamRoleCode(
    tx: import('@jp2/database').Prisma.TransactionClient,
    userId: string,
  ): Promise<string | null> {
    const teamRole = await tx.userRole.findFirst({
      where: { userId, revokedAt: null, role: { code: { startsWith: 'TEAM_' } } },
      select: { role: { select: { code: true } } },
    });
    return teamRole?.role.code ?? null;
  }

  /**
   * Strictly-increasing TOTP step consumption — the runtime role never holds a
   * direct UPDATE on the step columns (the step is the MFA evidence the whole
   * recovery boundary checks), so the consumption goes through the narrow
   * SECURITY DEFINER function, which re-applies the exact same filter.
   */
  private async consumeTotpStep(
    tx: Prisma.TransactionClient,
    enrollmentId: string,
    expectedStatus: 'PENDING' | 'ACTIVE',
    step: bigint,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ consumed: boolean }>>`
      SELECT "jp2_commerce"."jp2_consume_mfa_step"(${enrollmentId}, ${step}, ${expectedStatus}) AS consumed
    `;
    return rows[0]?.consumed === true;
  }

  private async createSession(
    tx: Prisma.TransactionClient,
    userId: string,
    mfaVerifiedAt: Date | null,
    metadata: RequestMetadata,
  ): Promise<CreatedSession> {
    const sessionId = randomUUID();
    const opaque = createOpaqueToken(sessionId);
    const csrf = createCsrfToken();
    const ttlSeconds = this.sessionTtlSeconds();
    await tx.session.create({ data: {
      id: sessionId, userId, refreshTokenHash: opaque.hash, csrfTokenHash: csrf.hash,
      mfaVerifiedAt, expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      ipAddress: metadata.ip, userAgent: metadata.userAgent,
    } });
    return { token: opaque.token, csrfToken: csrf.token, sessionId };
  }

  private sessionTtlSeconds(): number {
    const configured = Number(process.env.SESSION_TTL_SECONDS ?? 28_800);
    return Number.isFinite(configured) ? Math.min(604_800, Math.max(300, configured)) : 28_800;
  }

  private buildPrincipal(record: SessionRecord): Principal {
    const roles: PrincipalRole[] = record.user.userRoles.map((userRole) => {
      const profileType = userRole.role.profileType as ProfileType;
      const scope = userRole.role.scope as RoleScope;
      if (!(profileTypes as readonly string[]).includes(profileType) || !['GLOBAL', 'ORGANIZER'].includes(scope)) {
        throw new ApiException(HttpStatus.FORBIDDEN, 'ROLE_CONFIGURATION_INVALID', 'Role configuration is invalid');
      }
      return {
        code: userRole.role.code, profileType, scope, organizerId: userRole.organizerId,
      };
    });
    const permissions = new Map<string, Array<{ roleCode: string; profileType: ProfileType; organizerId: string | null }>>();
    for (const userRole of record.user.userRoles) {
      const profileType = userRole.role.profileType as ProfileType;
      for (const rolePermission of userRole.role.permissions) {
        const code = rolePermission.permission.code;
        const grants = permissions.get(code) ?? [];
        grants.push({ roleCode: userRole.role.code, profileType, organizerId: userRole.organizerId });
        permissions.set(code, grants);
      }
    }
    const profileTypesForUser = [...new Set(roles.map((role) => role.profileType))];
    const organizerIds = [...new Set(roles.map((role) => role.organizerId).filter((id): id is string => id !== null))];
    return {
      id: record.user.id,
      email: record.user.email,
      fullName: record.user.fullName,
      status: record.user.status,
      mfaEnabled: record.user.mfaEnabled,
      mustChangePassword: record.user.mustChangePassword,
      sessionId: record.id,
      sessionExpiresAt: record.expiresAt,
      mfaVerifiedAt: record.mfaVerifiedAt,
      csrfTokenHash: record.csrfTokenHash,
      sessionTokenHash: record.refreshTokenHash,
      roles,
      profileTypes: profileTypesForUser,
      organizerIds,
      isInternal: roles.some((role) => role.organizerId === null
        && (role.profileType === 'MASTER_ADMIN' || role.profileType === 'INTERNAL_OPERATOR')),
      permissions,
    };
  }

  private unauthorized(code = 'SESSION_INVALID', detail = 'Session is invalid, expired or revoked'): never {
    throw new ApiException(HttpStatus.UNAUTHORIZED, code, detail);
  }
}
