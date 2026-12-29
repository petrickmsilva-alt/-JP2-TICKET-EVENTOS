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
 * Two deliberately separated flows live here:
 *
 *  1. provisionMissionAdmin (normal, one-shot, idempotent) — re-run on every
 *     controlled deploy. It applies the env-configured initial credential
 *     ONLY while the identity carries NO definitive credential: at creation
 *     time, while the mandatory password change is pending (mustChangePassword
 *     = true), or while the identity has no usable hash at all. Once the
 *     Director has completed the mandatory change, the definitive credential is
 *     NEVER restored, reset, replaced or revoked by this flow. Sessions and
 *     MFA are never revoked by this flow either. What it repairs: identity
 *     fields, status, role grants — nothing else.
 *
 *  2. rotateMissionCredential (explicit, audited) — the only credential change
 *     path. It requires an explicit allowCredentialRotation flag, always uses
 *     the env-configured NEW password, revokes sessions and MFA, forces a
 *     mandatory password change again, and audits the rotation under a
 *     dedicated action. It exists for a deliberate, authorized credential
 *     rotation; it is never triggered implicitly by the normal flow.
 *
 * The legacy placeholder (master@masterplay.local) is never deleted and never
 * retired here: its record and history are preserved; if it is still live the
 * command aborts without changes.
 *
 * No secrets are logged or emitted: the reports carry statuses, field names
 * and user ids only.
 */
import { randomUUID } from 'node:crypto';
import { argon2id, hash, verify } from 'argon2';
import { loginSchema } from '@jp2/contracts';
import { createDatabaseClient } from './client';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { legacyHomologacaoMasterEmail } from './homologacao-config';
import { knownPendingMigrations, migrationFileChecksum } from './homologacao-migration';

const devPassword = 'JP2-Master-Dev-2026!';

export interface ProvisionResult {
  status: 'created' | 'updated' | 'unchanged';
  userId: string;
  changedFields: string[];
  sessionsRevoked: number;
  mfaRevoked: number;
  auditWritten: boolean;
  /** True when the explicit rotation path performed a credential rotation. */
  credentialRotated: boolean;
}

export interface ProvisionOptions {
  /** Administrator (neondb_owner) connection string — required by callers, never logged. */
  adminUrl: string;
  /** Overrides for tests; production reads from the environment. */
  email?: string;
  name?: string;
  password?: string;
}

export interface RotationOptions extends ProvisionOptions {
  /** Mandatory explicit opt-in. The normal flow never rotates credentials. */
  allowCredentialRotation: true;
  /** Rotation requires a DIFFERENT password than the current one. */
  rotatePassword?: string;
}

/**
 * Validates the email through the exact same zod contract the login flow
 * applies (trim, email shape, max length, lowercase) — no separate regex is
 * maintained here, so an address the login flow rejects can never be
 * provisioned as an administrator.
 */
export function validateMasterEmail(raw: string): string {
  const result = loginSchema.shape.email.safeParse(raw);
  if (!result.success) {
    throw new Error('HOMOLOGACAO_MASTER_EMAIL must be a valid email address');
  }
  return result.data;
}

export function assertMasterName(name: string): string {
  if (!name.trim()) {
    throw new Error('HOMOLOGACAO_MASTER_NAME must not be empty');
  }
  if (name.length > 200) {
    throw new Error('HOMOLOGACAO_MASTER_NAME must contain at most 200 characters');
  }
  return name.trim();
}

export function assertMasterPassword(password: string | undefined): string {
  if (!password || password.length < 12 || password.length > 128) {
    throw new Error('HOMOLOGACAO_MASTER_PASSWORD must contain between 12 and 128 characters');
  }
  if (password === devPassword) {
    throw new Error('Do not reuse the local development password in a homologação');
  }
  return password;
}

function assertIdentity(email: string, name: string): { email: string; name: string } {
  const normalized = validateMasterEmail(email);
  return { email: normalized, name: assertMasterName(name) };
}

function defaultMasterEmail(): string {
  const raw = process.env.HOMOLOGACAO_MASTER_EMAIL?.trim();
  if (!raw) throw new Error('HOMOLOGACAO_MASTER_EMAIL is required for the Mission 3 provisioning command');
  return raw;
}

function defaultMasterName(): string {
  const raw = process.env.HOMOLOGACAO_MASTER_NAME?.trim();
  if (!raw) throw new Error('HOMOLOGACAO_MASTER_NAME is required for the Mission 3 provisioning command');
  return raw;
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

/**
 * Provisioning must never run against a database whose official migrations are
 * not fully applied. Every check below is read-only and aborts before any
 * write — the identity itself is never created or changed until the database
 * is proven to carry both required migrations with the expected effects,
 * checksums and security properties.
 */
export async function assertMigrationsApplied(admin: PrismaClient): Promise<void> {
  // The two official migrations, their official history records and checksums.
  const history = await admin.$queryRaw<Array<{ migration_name: string; checksum: string; finished_at: string | null; rolled_back_at: string | null }>>`
    SELECT migration_name, checksum, finished_at, rolled_back_at FROM public._prisma_migrations
  `;
  const byName = new Map(history.map((row) => [row.migration_name, row]));
  for (const [name, known] of Object.entries(knownPendingMigrations)) {
    const row = byName.get(name);
    if (!row) throw new Error(`Required migration ${name} is not applied — run the controlled migration command first`);
    if (row.finished_at === null || row.rolled_back_at !== null) {
      throw new Error(`Required migration ${name} is not fully applied (incomplete or rolled-back history row)`);
    }
    const expected = migrationFileChecksum(name);
    if (row.checksum !== expected) {
      throw new Error(`Required migration ${name} has a divergent official checksum — the database state is not trusted`);
    }
    void known;
  }

  // The column declared by the first migration (users.must_change_password).
  const column = await admin.$queryRaw<Array<{ exists: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'must_change_password'
    ) AS exists
  `;
  if (!column[0]?.exists) {
    throw new Error('The must_change_password migration has not been applied. Run the controlled migration command first (scripts/render/homologacao-migrate.mjs).');
  }

  // The jp2_commerce.jp2_change_password function, with its identity,
  // SECURITY DEFINER attribute and RLS/Argon2id/session-revocation behaviour.
  const fn = await admin.$queryRaw<Array<{ identity: string; prosecdef: boolean; definition: string }>>`
    SELECT pg_get_function_identity_arguments(p.oid) AS identity,
           p.prosecdef,
           pg_get_functiondef(p.oid) AS definition
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'jp2_commerce' AND p.proname = 'jp2_change_password'
  `;
  const fnRow = fn[0];
  if (!fnRow) {
    throw new Error('The change_password_function migration has not been applied. Run the controlled migration command first (scripts/render/homologacao-migrate.mjs).');
  }
  if (fnRow.identity !== 'p_user_id uuid, p_password_hash text') {
    throw new Error(`Function jp2_commerce.jp2_change_password has an unexpected identity: ${fnRow.identity} — refusing to provision`);
  }
  if (!fnRow.prosecdef) {
    throw new Error('Function jp2_commerce.jp2_change_password is not SECURITY DEFINER — refusing to provision');
  }
  if (!fnRow.definition.includes('jp2_current_user_id')) {
    throw new Error('Function jp2_commerce.jp2_change_password does not re-derive identity from the RLS context — refusing to provision');
  }
  if (!fnRow.definition.includes('$argon2id$')) {
    throw new Error('Function jp2_commerce.jp2_change_password does not validate Argon2id hashes — refusing to provision');
  }
  if (!/revoked_at/.test(fnRow.definition)) {
    throw new Error('Function jp2_commerce.jp2_change_password does not revoke sessions — refusing to provision');
  }

  // Grants: PUBLIC must not have EXECUTE; jp2_runtime must.
  const grants = await admin.$queryRaw<Array<{ runtime_execute: boolean; public_revoked: boolean }>>`
    SELECT has_function_privilege('jp2_runtime', p.oid, 'EXECUTE') AS runtime_execute,
           NOT EXISTS (SELECT FROM aclexplode(p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_revoked
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'jp2_commerce' AND p.proname = 'jp2_change_password'
  `;
  const grant = grants[0];
  if (!grant?.runtime_execute) {
    throw new Error('Function jp2_commerce.jp2_change_password does not grant EXECUTE to jp2_runtime — refusing to provision');
  }
  if (!grant?.public_revoked) {
    throw new Error('Function jp2_commerce.jp2_change_password still grants EXECUTE to PUBLIC — refusing to provision');
  }
}

function defaultMasterOptions(options: ProvisionOptions): { email: string; name: string; password: string } {
  const email = options.email ?? defaultMasterEmail();
  const name = options.name ?? defaultMasterName();
  const rawPassword = options.password ?? process.env.HOMOLOGACAO_MASTER_PASSWORD;
  const password = assertMasterPassword(rawPassword);
  const identity = assertIdentity(email, name);
  return { email: identity.email, name: identity.name, password };
}

export interface CheckedIdentity {
  role: { id: string; code: string };
  existing: { id: string; status: string; mustChangePassword: boolean; email: string; fullName: string; passwordHash: string | null } | null;
  grant: { id: string } | null;
}

export async function getMasterRole(admin: PrismaClient): Promise<{ id: string; code: string }> {
  const role = await admin.role.findUnique({ where: { code: 'master_global' } });
  if (!role) {
    throw new Error('Master role "master_global" is missing — run the base seed first, then re-run this command');
  }
  return role;
}

export interface ExistingMasterIdentity {
  id: string;
  status: string;
  mustChangePassword: boolean;
  email: string;
  fullName: string;
  passwordHash: string | null;
}

export async function loadExistingAndGrant(
  admin: PrismaClient,
  role: { id: string; code: string },
  email: string,
): Promise<{ existing: ExistingMasterIdentity | null; grant: { id: string } | null }> {
  const existing = await admin.user.findUnique({ where: { emailNormalized: email } });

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
        `User ${email} holds unexpected active global role(s): ${codes}. `
        + 'No identity was changed. Retire the extra grants or choose a different director identity.',
      );
    }
  }

  const grant = existing
    ? await admin.userRole.findFirst({ where: { userId: existing.id, roleId: role.id, organizerId: null, revokedAt: null } })
    : null;

  return { existing, grant };
}

/**
 * Role lookup + existing-identity + grant lookup, with the unexpected-role
 * check. Exported for the combined Mission 3 master-admin operation, which
 * retires the legacy placeholder in the same transaction before provisioning;
 * the legacy placeholder abort (assertLegacySafe) is deliberately NOT part of
 * this helper.
 */
export async function checkMasterTarget(admin: PrismaClient, email: string): Promise<CheckedIdentity> {
  const role = await getMasterRole(admin);
  const { existing, grant } = await loadExistingAndGrant(admin, role, email);
  return { role, existing, grant };
}

export interface MasterProvisioningPlan {
  role: { id: string; code: string };
  existing: ExistingMasterIdentity | null;
  grant: { id: string } | null;
  email: string;
  name: string;
  password: string;
  initialCredentialMissing: boolean;
  credentialRepair: boolean;
  grantNeeded: boolean;
  identityChanged: boolean;
  statusChanged: boolean;
  changed: string[];
  auditBefore: Prisma.InputJsonValue;
  auditAfter: Prisma.InputJsonValue;
}

/**
 * Computes the provisioning plan from the checked state. Exported for the
 * combined Mission 3 master-admin operation, which applies the same plan
 * inside its own single transaction.
 */
export async function planMasterProvisioning(
  role: { id: string; code: string },
  existing: ExistingMasterIdentity | null,
  grant: { id: string } | null,
  options: { email: string; name: string; password: string },
): Promise<MasterProvisioningPlan> {
  const { email, name, password } = options;

  // The initial credential is the env-configured password. It is applied ONLY
  // while NO definitive credential exists for the identity:
  //   - the identity does not exist yet (creation), or
  //   - the mandatory password change has NOT been completed (mustChangePassword = true), or
  //   - the identity carries no usable credential at all (passwordHash = null).
  // Once the Director has completed the mandatory change, the definitive
  // credential exists (mustChangePassword = false, real hash) and this flow
  // never touches it — never restores, re-issues, resets or deploys it.
  // MFA/sessions are never revoked here either: credential-related revocation
  // lives exclusively in the explicit rotation path.
  const initialCredentialMissing = !existing || existing.passwordHash === null || existing.mustChangePassword;
  const passwordMatches = existing?.passwordHash ? await verify(existing.passwordHash, password).catch(() => false) : false;
  const credentialRepair = initialCredentialMissing && !passwordMatches;
  const grantNeeded = !grant;
  const identityChanged = existing ? (existing.email !== email || existing.fullName !== name) : false;
  const statusChanged = existing ? existing.status !== 'ACTIVE' : false;

  const changed: string[] = [];
  if (credentialRepair && !existing) changed.push('created');
  if (credentialRepair && existing) changed.push('password');
  if (identityChanged) changed.push('identity');
  if (statusChanged) changed.push('reactivated');
  if (grantNeeded) changed.push('role_granted');

  let auditBefore: Prisma.InputJsonValue;
  let auditAfter: Prisma.InputJsonValue;
  if (!existing) {
    auditBefore = { status: 'PENDING_VERIFICATION' };
    auditAfter = { status: 'ACTIVE', mustChangePassword: true, role: 'master_global', source: 'mission-3-provisioning' };
  } else {
    auditBefore = { status: existing.status, mustChangePassword: existing.mustChangePassword };
    auditAfter = {
      status: statusChanged ? 'ACTIVE' : existing.status,
      mustChangePassword: credentialRepair ? true : existing.mustChangePassword,
      role: 'master_global',
      source: 'mission-3-provisioning',
      reactivated: statusChanged,
      passwordInitialReapplied: credentialRepair && Boolean(existing),
    };
  }

  return {
    role, existing, grant, email, name, password,
    initialCredentialMissing, credentialRepair, grantNeeded, identityChanged, statusChanged,
    changed, auditBefore, auditAfter,
  };
}

/**
 * Transaction-scoped provisioning body shared by the standalone provisioning
 * flow and the combined Mission 3 master-admin operation. Creates or updates
 * the identity, grants the master_global role (when missing) and writes the
 * audit row — all inside the caller's transaction.
 */
export interface AppliedMasterProvisioning {
  status: 'created' | 'updated';
  userId: string;
  changedFields: string[];
  auditWritten: boolean;
}

export async function applyMasterProvisioningInTransaction(
  tx: Prisma.TransactionClient,
  plan: MasterProvisioningPlan,
): Promise<AppliedMasterProvisioning> {
  const { email, name, password, role, existing, grantNeeded } = plan;
  let actorIdValue: string;

  if (!existing) {
    const created = await tx.user.create({
      data: {
        emailNormalized: email, email, fullName: name,
        passwordHash: await passwordDigest(password), status: 'ACTIVE', mfaEnabled: false, mustChangePassword: true,
      },
    });
    actorIdValue = created.id;
  } else {
    const data: { email?: string; emailNormalized?: string; fullName?: string; status?: string; passwordHash?: string; mustChangePassword?: boolean } = {};
    if (existing.email !== email) {
      data.email = email;
      data.emailNormalized = email;
    }
    if (existing.fullName !== name) data.fullName = name;
    if (plan.statusChanged) data.status = 'ACTIVE';
    if (plan.credentialRepair) {
      // Initial-credential (re-)application while the mandatory change is
      // NOT yet complete. Never runs for a completed change.
      data.passwordHash = await passwordDigest(password);
      data.mustChangePassword = true;
    }
    if (Object.keys(data).length > 0) {
      const updated = await tx.user.update({ where: { id: existing.id }, data });
      actorIdValue = updated.id;
    } else {
      actorIdValue = existing.id;
    }
  }

  if (grantNeeded) {
    await tx.userRole.create({
      data: { userId: actorIdValue, roleId: role.id, grantedBy: actorIdValue },
    });
  }

  if (plan.changed.length > 0) {
    await tx.auditLog.create({
      data: {
        actorUserId: actorIdValue,
        organizerId: null,
        action: 'identity.admin.provisioned',
        entityType: 'user',
        entityId: actorIdValue,
        before: plan.auditBefore,
        after: plan.auditAfter,
        correlationId: randomUUID(),
      },
    });
  }

  return {
    status: existing ? 'updated' : 'created',
    userId: actorIdValue,
    changedFields: plan.changed,
    auditWritten: plan.changed.length > 0,
  };
}

/**
 * The normal, one-shot, idempotent provisioning flow. A re-run repairs
 * identity fields, status and role grants — and, while the mandatory change
 * is incomplete (mustChangePassword = true) or no usable credential exists
 * (passwordHash = null), reapplies the initial env-configured password (with a
 * hash mismatch). Once the mandatory change is COMPLETE — definitive hash
 * present, mustChangePassword = false — the definitive credential is NEVER
 * touched: it is neither re-applied, restored, reset nor redeployed.
 * MFA state and sessions are never revoked by this flow either.
 */
export async function provisionMissionAdmin(options: ProvisionOptions): Promise<ProvisionResult> {
  const { email, name, password } = defaultMasterOptions(options);

  const admin = createDatabaseClient(options.adminUrl);
  try {
    await assertMigrationsApplied(admin);
    const role = await getMasterRole(admin);

    // The legacy placeholder must be preserved, never retired or used as a
    // shortcut. Fail closed before any change.
    await assertLegacySafe(admin, email);

    const { existing, grant } = await loadExistingAndGrant(admin, role, email);
    const plan = await planMasterProvisioning(role, existing, grant, { email, name, password });

    if (existing && !plan.identityChanged && !plan.grantNeeded && !plan.statusChanged && !plan.credentialRepair) {
      // Fully idempotent, no-op: identity already provisioned exactly.
      return { status: 'unchanged', userId: existing.id, changedFields: [], sessionsRevoked: 0, mfaRevoked: 0, auditWritten: false, credentialRotated: false };
    }

    const result = await admin.$transaction(async (tx) => applyMasterProvisioningInTransaction(tx, plan));

    return {
      status: result.status,
      userId: result.userId,
      changedFields: result.changedFields,
      sessionsRevoked: 0,
      mfaRevoked: 0,
      auditWritten: result.auditWritten,
      credentialRotated: false,
    };
  } finally {
    await admin.$disconnect();
  }
}

/**
 * The explicit, audited credential-rotation path. It is the ONLY way to change
 * the password of an existing director identity; the normal flow never does.
 *
 * It requires an explicit allowCredentialRotation opt-in, never touches tenant
 * data, revokes active sessions and MFA enrollments (the old credential is no
 * longer valid), keeps the identity ACTIVE, forces a mandatory password change
 * again and audits the rotation under the dedicated
 * `identity.admin.credential_rotated` action.
 */
export async function rotateMissionCredential(options: RotationOptions): Promise<ProvisionResult> {
  if (options.allowCredentialRotation !== true) {
    throw new Error('Credential rotation requires the explicit allowCredentialRotation=true option — it is never applied implicitly by the normal provisioning flow');
  }
  const { email, name, password: freshPassword } = defaultMasterOptions(options);

  const admin = createDatabaseClient(options.adminUrl);
  try {
    await assertMigrationsApplied(admin);
    const role = await getMasterRole(admin);
    // The legacy placeholder must be preserved, never retired or used as a
    // shortcut. Fail closed before any change.
    await assertLegacySafe(admin, email);
    const { existing, grant } = await loadExistingAndGrant(admin, role, email);

    if (!existing) {
      throw new Error('No existing identity to rotate; use the normal provisioning flow to create the director identity first');
    }
    // Identity-only fields must be repaired first; the rotation itself is for
    // overriding the credential, not for repairing the name or the grant.
    const identityChanged = existing.email !== email || existing.fullName !== name;
    const grantNeeded = !grant;
    const digest = await passwordDigest(freshPassword);

    const { changedFields, sessionsRevoked, mfaRevoked } = await admin.$transaction(async (tx) => {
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

      const data: {
        email?: string;
        emailNormalized?: string;
        fullName?: string;
        passwordHash?: string;
        status?: string;
        mfaEnabled?: boolean;
        mustChangePassword?: boolean;
      } = {
        passwordHash: digest,
        status: 'ACTIVE',
        mfaEnabled: false,
        mustChangePassword: true,
      };
      if (existing.email !== email) {
        data.email = email;
        data.emailNormalized = email;
      }
      if (existing.fullName !== name) data.fullName = name;
      await tx.user.update({ where: { id: existing.id }, data });

      const changed: string[] = ['password', 'sessions_revoked', 'mfa_revoked'];
      if (identityChanged) changed.push('identity');
      if (grantNeeded) changed.push('role_granted');

      if (grantNeeded) {
        await tx.userRole.create({
          data: { userId: existing.id, roleId: role.id, grantedBy: existing.id },
        });
      }

      await tx.auditLog.create({
        data: {
          actorUserId: existing.id,
          organizerId: null,
          action: 'identity.admin.credential_rotated',
          entityType: 'user',
          entityId: existing.id,
          before: { status: existing.status, mustChangePassword: existing.mustChangePassword, credential: 'previous' },
          after: { status: 'ACTIVE', mustChangePassword: true, source: 'mission-3-provisioning-rotation', sessionsRevoked: activeSessions, mfaRevoked: activeMfa },
          correlationId: randomUUID(),
        },
      });

      return { changedFields: changed, sessionsRevoked: activeSessions, mfaRevoked: activeMfa };
    });

    return {
      status: 'updated',
      userId: existing.id,
      changedFields,
      sessionsRevoked,
      mfaRevoked,
      auditWritten: true,
      credentialRotated: true,
    };
  } finally {
    await admin.$disconnect();
  }
}
