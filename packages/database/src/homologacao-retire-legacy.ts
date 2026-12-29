/**
 * Operational retirement of the legacy homologação placeholder identity
 * (`master@masterplay.local`).
 *
 * Origin (Mission 3 blockage, workflow run 52515028562): the Mission 2
 * dedicated homologação seed provisions the director identity through the
 * same flow that creates the legacy placeholder when the official identity
 * is configured through environment variables. A default-env seed (without
 * `HOMOLOGACAO_MASTER_EMAIL`) still pre-creates the placeholder as the
 * ACTIVE `master_global` master; once the official, env-configured identity
 * exists, the Mission 3 controlled flow (Etapa A: migrate; Etapa B: provision)
 * aborts on the live placeholder. Re-running the Mission 2 seed is not a
 * valid recovery — it is not idempotent-safe for an existing database, it
 * writes tenant data, and it is not the right repair tool for one identity.
 *
 * This module provides the dedicated, narrow, one-shot retirement the
 * Mission 3 runbook needs:
 *
 *  - Strict identity identification: the target is ALWAYS the legacy
 *    placeholder constant. Any explicitly-provided target that does not
 *    normalize to it aborts with no changes. The official, env-configured
 *    identity is never a retirement target, never deleted, never revoked.
 *
 *  - Read-only preflight: every check runs before any write. Any active
 *    session or any active MFA enrollment aborts with no changes. Every
 *    active grant must be provably the placeholder's own `master_global`
 *    GLOBAL-scope, organizer-less grant; anything else aborts with no
 *    changes. Only then are the (verified) grants revoked.
 *
 *  - Single transaction with rollback: the grant revocations, the status
 *    transition to PENDING_VERIFICATION and the audit record are applied
 *    atomically. If any step fails — including a fresh re-check inside the
 *    transaction — nothing is written.
 *
 *  - Idempotent: a second run over an already-retired placeholder is a pure
 *    no-op (status `unchanged`, zero changes, zero new audit rows).
 *
 *  - Preservation: no row is deleted, no history is deleted and no
 *    unrelated row (events, organizers, orders, payments, other identities)
 *    is touched. The placeholder record itself is preserved — only its
 *    status (and the updated_at the database's own set_updated_at trigger
 *    necessarily advances on any update) and the revokedAt/revokedBy of its
 *    own grants change; its email, name, passwordHash, mfaEnabled,
 *    mustChangePassword, lastLoginAt, createdAt and every other fact remain
 *    byte-identical.
 *
 * No secrets are logged or emitted: the results carry statuses, grant
 * details and the user id only.
 */
import { randomUUID } from 'node:crypto';
import { loginSchema } from '@jp2/contracts';
import { createDatabaseClient } from './client';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { legacyHomologacaoMasterEmail } from './homologacao-config';

export type RetireLegacyStatus = 'retired' | 'unchanged' | 'absent';

export interface RetireLegacyGrantReport {
  id: string;
  roleCode: string;
  scope: string;
  organizerId: string | null;
}

export interface RetireLegacyOptions {
  /** Administrator (neondb_owner) connection string — never logged. */
  adminUrl: string;
  /**
   * Explicit target identity. It MUST equal the legacy placeholder identity
   * (after trim + lowercase) — anything else aborts with no changes. When
   * omitted, the legacy placeholder constant is used.
   */
  email?: string;
  /**
   * When true, performs the read-only preflight and returns the report of
   * what the retirement WOULD change, without applying anything. The normal
   * production usage is an explicit `--confirm` that sets this to false.
   */
  dryRun?: boolean;
}

export interface RetireLegacyResult {
  status: RetireLegacyStatus;
  /** Id of the retired placeholder; null when the placeholder does not exist. */
  userId: string | null;
  /** True when the report reflects the planned changes and nothing was applied. */
  dryRun: boolean;
  /** Active grants that were (or, in a dry-run, would be) revoked. */
  grantsRevoked: number;
  /** Role-scoped details of the grants that were (or would be) revoked. */
  revokedGrants: RetireLegacyGrantReport[];
  /** Whether an audit row was created (false for dry-runs and no-ops). */
  auditWritten: boolean;
  /** Only the field-level facts that changed. */
  changedFields: string[];
  /** Human-readable note for the operator. */
  note: string;
}

/**
 * Strict, normalized-email validation of the retirement target. Exported so
 * the strictness is unit-testable and the CLI cannot mis-identify the target.
 */
export function assertLegacyRetirementTarget(raw: string | undefined): string {
  const target = raw === undefined ? legacyHomologacaoMasterEmail : raw.trim().toLowerCase();
  const parsed = loginSchema.shape.email.safeParse(target);
  if (!parsed.success) {
    throw new Error('Legacy retirement target must be a valid email address');
  }
  // Strict, normalized-email match against the legacy placeholder constant.
  // Any other address — real or synthetic — aborts before any write.
  if (parsed.data !== legacyHomologacaoMasterEmail) {
    throw new Error(
      'Legacy retirement target must equal the legacy placeholder identity; no identity is changed',
    );
  }
  return parsed.data;
}

async function loadPlaceholderGrants(
  tx: Prisma.TransactionClient | PrismaClient,
  userId: string,
) {
  return tx.userRole.findMany({
    where: { userId, revokedAt: null },
    include: { role: true },
  });
}

function assertGrantsArePlaceholderMasterGrants(grants: Array<{ role: { code: string; scope: string }; organizerId: string | null }>) {
  for (const grant of grants) {
    if (grant.role.code !== 'master_global' || grant.role.scope !== 'GLOBAL') {
      throw new Error(
        `Legacy placeholder has a non-global or unexpected grant (role: ${grant.role.code}, scope: ${grant.role.scope}); no identity is changed`,
      );
    }
    if (grant.organizerId !== null) {
      throw new Error(
        'Legacy placeholder has an organizer-scoped grant; no identity is changed',
      );
    }
  }
}

export interface AppliedLegacyRetirement {
  status: 'absent' | 'unchanged' | 'retired';
  /** Resolves to the placeholder's id (null when absent). */
  userId: string | null;
  grantsRevoked: number;
  changedFields: string[];
  revokedGrants: RetireLegacyGrantReport[];
  auditWritten: boolean;
}

/**
 * The transaction-scoped retirement body shared by the standalone CLI and the
 * combined Mission 3 master-admin operation. Everything it does is inside the
 * caller's transaction: pre-flight checks are re-done fresh, and any abort
 * rolls the transaction back (no partial retirement).
 */
export async function applyLegacyRetirementInTransaction(
  tx: Prisma.TransactionClient,
  email: string,
): Promise<AppliedLegacyRetirement> {
  const now = new Date();
  const fresh = await tx.user.findUnique({ where: { emailNormalized: email } });
  if (!fresh) {
    return { status: 'absent', userId: null, grantsRevoked: 0, changedFields: [], revokedGrants: [], auditWritten: false };
  }
  const freshSessions = await tx.session.count({ where: { userId: fresh.id, revokedAt: null } });
  const freshMfa = await tx.mfaEnrollment.count({ where: { userId: fresh.id, revokedAt: null } });
  if (freshSessions > 0) {
    throw new Error(
      `Legacy placeholder has ${freshSessions} active session(s); no identity was changed.`,
    );
  }
  if (freshMfa > 0) {
    throw new Error(
      `Legacy placeholder has ${freshMfa} active MFA enrollment(s); no identity was changed.`,
    );
  }
  const freshGrants = await loadPlaceholderGrants(tx, fresh.id);
  assertGrantsArePlaceholderMasterGrants(freshGrants);
  const freshStatusChanged = fresh.status !== 'PENDING_VERIFICATION';
  if (!freshStatusChanged && freshGrants.length === 0) {
    return { status: 'unchanged', userId: fresh.id, grantsRevoked: 0, changedFields: [], revokedGrants: [], auditWritten: false };
  }

  const revocations = await tx.userRole.updateMany({
    where: { userId: fresh.id, revokedAt: null },
    data: { revokedAt: now, revokedBy: fresh.id },
  });
  const appliedFields: string[] = [];
  if (revocations.count > 0) appliedFields.push('role_grants_revoked');
  if (freshStatusChanged) {
    // Raw status-only update. The database's own set_updated_at trigger
    // (BEFORE UPDATE ON users, installed at migration time) re-stamps
    // updated_at = now() for ANY status change — that side effect is
    // unavoidable and reported honestly in changedFields. Every other
    // placeholder field remains byte-identical.
    await tx.$executeRaw`UPDATE users SET status = 'PENDING_VERIFICATION' WHERE id = ${fresh.id}::uuid`;
    appliedFields.push('status', 'updated_at');
  }

  await tx.auditLog.create({
    data: {
      actorUserId: fresh.id,
      organizerId: null,
      action: 'identity.admin.legacy_placeholder_retired',
      entityType: 'user',
      entityId: fresh.id,
      before: {
        status: fresh.status,
        activeSessions: 0,
        activeMfa: 0,
        activeGrants: freshGrants.map((grant) => ({ roleCode: grant.role.code, scope: grant.role.scope, organizerId: grant.organizerId })),
      },
      after: {
        status: 'PENDING_VERIFICATION',
        retired: true,
        grantsRevoked: revocations.count,
        reason: 'placeholder retired; director is env-configured',
      },
      correlationId: randomUUID(),
    },
  });

  return {
    status: 'retired',
    userId: fresh.id,
    grantsRevoked: revocations.count,
    changedFields: appliedFields,
    revokedGrants: reportGrants(freshGrants),
    auditWritten: true,
  };
}

function reportGrants(grants: Array<{ id: string; organizerId: string | null; role: { code: string; scope: string } }>) {
  return grants.map((grant) => ({
    id: grant.id,
    roleCode: grant.role.code,
    scope: grant.role.scope,
    organizerId: grant.organizerId,
  }));
}

/**
 * Read-only preflight and the single-transaction retirement.
 *
 * `dryRun: true` performs the full read-only checks and returns what would be
 * applied, without touching a single row. Otherwise the revocation, status,
 * and audit are applied atomically in ONE transaction.
 */
export async function retireLegacyPlaceholder(options: RetireLegacyOptions): Promise<RetireLegacyResult> {
  const email = assertLegacyRetirementTarget(options.email);
  const admin = createDatabaseClient(options.adminUrl);
  try {
    // Read-only preflight (also the dry-run path). Reported findings mirror
    // the transaction below, which re-checks everything fresh.
    const legacy = await admin.user.findUnique({ where: { emailNormalized: email } });
    if (!legacy) {
      return {
        status: 'absent',
        userId: null,
        dryRun: Boolean(options.dryRun),
        grantsRevoked: 0,
        revokedGrants: [],
        auditWritten: false,
        changedFields: [],
        note: 'Legacy placeholder identity does not exist — nothing to retire.',
      };
    }

    const activeSessions = await admin.session.count({ where: { userId: legacy.id, revokedAt: null } });
    const activeMfa = await admin.mfaEnrollment.count({ where: { userId: legacy.id, revokedAt: null } });
    if (activeSessions > 0) {
      throw new Error(
        `Legacy placeholder has ${activeSessions} active session(s); no identity is changed. Revoke or retire them through the normal session flow, then re-run this command.`,
      );
    }
    if (activeMfa > 0) {
      throw new Error(
        `Legacy placeholder has ${activeMfa} active MFA enrollment(s); no identity is changed. Revoke or disable them through the normal MFA flow, then re-run this command.`,
      );
    }

    const grants = await loadPlaceholderGrants(admin, legacy.id);
    assertGrantsArePlaceholderMasterGrants(grants);

    const statusChanged = legacy.status !== 'PENDING_VERIFICATION';
    const wouldRevoke = grants.length > 0;
    const changedFields: string[] = [];
    if (wouldRevoke) changedFields.push('role_grants_revoked');
    if (statusChanged) changedFields.push('status', 'updated_at'); // the DB trigger re-stamps it on any status change

    if (!statusChanged && !wouldRevoke) {
      return {
        status: 'unchanged',
        userId: legacy.id,
        dryRun: Boolean(options.dryRun),
        grantsRevoked: 0,
        revokedGrants: [],
        auditWritten: false,
        changedFields: [],
        note: 'Legacy placeholder is already retired (status PENDING_VERIFICATION, no sessions/grants/MFA) — nothing to do.',
      };
    }

    if (options.dryRun) {
      return {
        status: 'retired',
        userId: legacy.id,
        dryRun: true,
        grantsRevoked: grants.length,
        revokedGrants: reportGrants(grants),
        auditWritten: false,
        changedFields,
        note: 'DRY-RUN — no changes will be applied; re-run with --confirm to authorize the retirement.',
      };
    }

    // Single transaction with rollback: every write is applied atomically.
    const result = await admin.$transaction(async (tx) => applyLegacyRetirementInTransaction(tx, email));

    if (result.status === 'absent') {
      return { status: 'absent', userId: null, dryRun: false, grantsRevoked: 0, revokedGrants: [], auditWritten: false, changedFields: [], note: 'Legacy placeholder identity does not exist — nothing to retire.' };
    }
    if (result.status === 'unchanged') {
      return { status: 'unchanged', userId: legacy.id, dryRun: false, grantsRevoked: 0, revokedGrants: [], auditWritten: false, changedFields: [], note: 'Legacy placeholder is already retired — nothing to do.' };
    }

    return {
      status: 'retired',
      userId: legacy.id,
      dryRun: false,
      grantsRevoked: result.grantsRevoked,
      revokedGrants: result.revokedGrants,
      auditWritten: result.auditWritten,
      changedFields: result.changedFields,
      note: 'Legacy placeholder retired: grants revoked, status PENDING_VERIFICATION, audit recorded.',
    };
  } finally {
    await admin.$disconnect();
  }
}
