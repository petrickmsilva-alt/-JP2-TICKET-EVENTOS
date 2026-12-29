/**
 * Mission 3 — idempotent, identity-only MASTER_ADMIN provisioning.
 *
 * The dedicated Mission 2 seed provisions the master identity AND synthetic
 * tenant data (events, organizers, venues, synthetic users). That seed requires
 * a brand new, dedicated database. This module is deliberately narrower: it
 * provisions exactly one identity (the master_global director) of an existing
 * JP2 database, leaving every tenant, business, event, payment, order,
 * organizer, audit and synthetic row untouched.
 *
 * It is idempotent and safe to re-run: an already-provisioned identity is a
 * no-op; other states are repaired (password, status, role grant) and old
 * sessions/MFA are revoked when the credential or the status changes. The
 * legacy placeholder (master@masterplay.local) is never deleted and never
 * retired here: its record and history are preserved; if it is still live the
 * command aborts without changes.
 *
 * No secrets are logged or emitted: the report carries statuses, field names
 * and user ids only.
 */
import { randomUUID } from 'node:crypto';
import { argon2id, hash, verify } from 'argon2';
import { createDatabaseClient } from './client';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { legacyHomologacaoMasterEmail } from './homologacao-config';

const devPassword = 'JP2-Master-Dev-2026!';
const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export interface ProvisionResult {
  status: 'created' | 'updated' | 'unchanged';
  userId: string;
  changedFields: string[];
  sessionsRevoked: number;
  mfaRevoked: number;
  auditWritten: boolean;
}

export interface ProvisionOptions {
  /** Administrator (neondb_owner) connection string — required by callers, never logged. */
  adminUrl: string;
  /** Overrides for tests; production reads from the environment. */
  email?: string;
  name?: string;
  password?: string;
}

function defaultMasterEmail(): string {
  const raw = process.env.HOMOLOGACAO_MASTER_EMAIL?.trim().toLowerCase();
  if (!raw) {
    throw new Error('HOMOLOGACAO_MASTER_EMAIL is required for the Mission 3 provisioning command');
  }
  return raw;
}

function defaultMasterName(): string {
  const raw = process.env.HOMOLOGACAO_MASTER_NAME?.trim();
  if (!raw) {
    throw new Error('HOMOLOGACAO_MASTER_NAME is required for the Mission 3 provisioning command');
  }
  return raw;
}

function assertIdentity(email: string, name: string): { email: string; name: string } {
  const normalized = email.trim().toLowerCase();
  if (normalized.length > 254 || !emailPattern.test(normalized)) {
    throw new Error('HOMOLOGACAO_MASTER_EMAIL must be a valid email address');
  }
  if (name.length > 200) {
    throw new Error('HOMOLOGACAO_MASTER_NAME must contain at most 200 characters');
  }
  if (!name.trim()) {
    throw new Error('HOMOLOGACAO_MASTER_NAME must not be empty');
  }
  return { email: normalized, name: name.trim() };
}

function assertPassword(password: string | undefined): string {
  if (!password || password.length < 12 || password.length > 128) {
    throw new Error('HOMOLOGACAO_MASTER_PASSWORD must contain between 12 and 128 characters');
  }
  if (password === devPassword) {
    throw new Error('Do not reuse the local development password in a homologação');
  }
  return password;
}

async function passwordDigest(value: string): Promise<string> {
  return hash(value, { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
}

/**
 * The legacy placeholder is never deleted and never retired here: its record
 * and history must remain intact. If it is still live when the env-configured
 * director identity is provisioned, we abort without changes — provisioning
 * must not silently retire, reactivate or delete a previous director identity.
 */
async function assertLegacySafe(admin: PrismaClient, masterEmail: string): Promise<void> {
  if (masterEmail === legacyHomologacaoMasterEmail) return;
  const legacy = await admin.user.findUnique({ where: { emailNormalized: legacyHomologacaoMasterEmail } });
  if (!legacy) return;
  const activeSessions = await admin.session.count({ where: { userId: legacy.id, revokedAt: null } });
  const activeGrants = await admin.userRole.count({ where: { userId: legacy.id, revokedAt: null } });
  const activeMfa = await admin.mfaEnrollment.count({ where: { userId: legacy.id, revokedAt: null } });
  if (legacy.status !== 'PENDING_VERIFICATION' || activeSessions > 0 || activeGrants > 0 || activeMfa > 0) {
    throw new Error(
      `Legacy homologação placeholder is still live (status: ${legacy.status}, active sessions: ${activeSessions}, `
      + `active role grants: ${activeGrants}, active MFA enrollments: ${activeMfa}). `
      + 'No identity was changed. Retire it through the Mission 2 flow or as an operator, then re-run this command.',
    );
  }
}

async function assertMustChangePasswordColumn(admin: PrismaClient): Promise<void> {
  const result = await admin.$queryRaw<Array<{ exists: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'must_change_password'
    ) AS exists
  `;
  if (!result[0]?.exists) {
    throw new Error(
      'The must_change_password migration has not been applied. '
      + 'Run the controlled migration command first (scripts/render/homologacao-migrate.mjs).',
    );
  }
}

export async function provisionMissionAdmin(options: ProvisionOptions): Promise<ProvisionResult> {
  const email = options.email ?? defaultMasterEmail();
  const name = options.name ?? defaultMasterName();
  const rawPassword = options.password ?? process.env.HOMOLOGACAO_MASTER_PASSWORD;
  const password = assertPassword(rawPassword);
  const identity = assertIdentity(email, name);

  const admin = createDatabaseClient(options.adminUrl);
  try {
    await assertMustChangePasswordColumn(admin);

    const role = await admin.role.findUnique({ where: { code: 'master_global' } });
    if (!role) {
      throw new Error('Master role "master_global" is missing — run the base seed first, then re-run this command');
    }

    // Fail closed before any change: the legacy placeholder must be preserved,
    // never retired or used as a shortcut.
    await assertLegacySafe(admin, identity.email);

    const existing = await admin.user.findUnique({ where: { emailNormalized: identity.email } });

    if (existing) {
      // The identity must carry exactly the master_global global role; anything
      // else is a conflict and must change nothing.
      const unexpectedRoles = await admin.userRole.findMany({
        where: { userId: existing.id, revokedAt: null, organizerId: null, roleId: { not: role.id } },
        select: { role: { select: { code: true } } },
      });
      if (unexpectedRoles.length > 0) {
        const codes = unexpectedRoles.map((grant) => grant.role.code).join(', ');
        throw new Error(
          `User ${identity.email} holds unexpected active global role(s): ${codes}. `
          + 'No identity was changed. Retire the extra grants or choose a different director identity.',
        );
      }
    }

    const passwordMatches = existing?.passwordHash ? await verify(existing.passwordHash, password).catch(() => false) : false;
    const reactivated = Boolean(existing && existing.status !== 'ACTIVE');
    const passwordChanged = !existing || !passwordMatches;
    const authenticationChanged = passwordChanged || reactivated;

    const grant = existing
      ? await admin.userRole.findFirst({ where: { userId: existing.id, roleId: role.id, organizerId: null, revokedAt: null } })
      : null;
    const grantNeeded = !grant;

    // Fully idempotent, no-op: the identity is already provisioned exactly.
    if (existing && !authenticationChanged && !grantNeeded) {
      return { status: 'unchanged', userId: existing.id, changedFields: [], sessionsRevoked: 0, mfaRevoked: 0, auditWritten: false };
    }

    const digest = passwordChanged ? await passwordDigest(password) : undefined;

    // The whole write sequence is atomic: credential change, session/MFA
    // revocation, identity repair, role grant and audit are one transaction.
    const { actorId, changedFields, sessionsRevoked, mfaRevoked } = await admin.$transaction(async (tx) => {
      let sessionsRevoked = 0;
      let mfaRevoked = 0;
      if (authenticationChanged && existing) {
        const activeSessions = await tx.session.count({ where: { userId: existing.id, revokedAt: null } });
        const activeMfa = await tx.mfaEnrollment.count({ where: { userId: existing.id, revokedAt: null } });
        const now = new Date();
        await tx.session.updateMany({
          where: { userId: existing.id, revokedAt: null },
          data: { revokedAt: now, mfaVerifiedAt: null },
        });
        await tx.mfaEnrollment.updateMany({
          where: { userId: existing.id, revokedAt: null },
          data: { status: 'REVOKED', revokedAt: now, lastTotpStep: null },
        });
        sessionsRevoked = activeSessions;
        mfaRevoked = activeMfa;
      }

      const changed: string[] = [];
      let actorId: string;
      let auditAction: string;
      let auditBefore: Prisma.InputJsonValue;
      let auditAfter: Prisma.InputJsonValue;

      if (!existing) {
        const created = await tx.user.create({
          data: {
            emailNormalized: identity.email, email: identity.email, fullName: identity.name,
            passwordHash: digest as string, status: 'ACTIVE', mfaEnabled: false, mustChangePassword: true,
          },
        });
        actorId = created.id;
        changed.push('created');
        auditAction = 'identity.admin.provisioned';
        auditBefore = { status: 'PENDING_VERIFICATION' };
        auditAfter = { status: 'ACTIVE', mustChangePassword: true, role: 'master_global', source: 'mission-3-provisioning' };
      } else {
        if (passwordChanged) changed.push('password');
        if (reactivated) changed.push('reactivated');
        if (existing.email !== identity.email || existing.fullName !== identity.name) changed.push('identity');
        if (sessionsRevoked > 0) changed.push('sessions_revoked');
        if (mfaRevoked > 0) changed.push('mfa_revoked');
        if (grantNeeded) changed.push('role_granted');
        auditAction = authenticationChanged ? 'identity.admin.credential_changed' : 'identity.admin.provisioned';
        auditBefore = { status: existing.status, mustChangePassword: existing.mustChangePassword };
        auditAfter = {
          status: 'ACTIVE',
          mustChangePassword: authenticationChanged ? true : existing.mustChangePassword,
          role: 'master_global',
          source: 'mission-3-provisioning',
          sessionsRevoked,
          mfaRevoked,
        };

        const data: {
          email?: string;
          fullName?: string;
          passwordHash?: string;
          status?: string;
          mfaEnabled?: boolean;
          mustChangePassword?: boolean;
        } = {};
        if (existing.email !== identity.email) data.email = identity.email;
        if (existing.fullName !== identity.name) data.fullName = identity.name;
        if (authenticationChanged) {
          data.status = 'ACTIVE';
          data.mfaEnabled = false;
          data.mustChangePassword = true;
        }
        if (passwordChanged) data.passwordHash = digest as string;
        if (Object.keys(data).length > 0) {
          const updated = await tx.user.update({ where: { id: existing.id }, data });
          actorId = updated.id;
        } else {
          // Only the role grant needs work — do not rewrite the identity.
          actorId = existing.id;
        }
      }

      if (grantNeeded) {
        await tx.userRole.create({
          data: { userId: actorId, roleId: role.id, grantedBy: actorId },
        });
      }

      if (changed.length > 0 || !existing) {
        await tx.auditLog.create({
          data: {
            actorUserId: actorId,
            organizerId: null,
            action: auditAction,
            entityType: 'user',
            entityId: actorId,
            before: auditBefore,
            after: auditAfter,
            correlationId: randomUUID(),
          },
        });
      }

      return { actorId, changedFields: changed, sessionsRevoked, mfaRevoked };
    });

    return {
      status: existing ? 'updated' : 'created',
      userId: actorId,
      changedFields,
      sessionsRevoked,
      mfaRevoked,
      auditWritten: changedFields.length > 0 || !existing,
    };
  } finally {
    await admin.$disconnect();
  }
}
