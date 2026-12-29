/**
 * Mission 3 — combined, controlled, idempotent operational flow:
 * retirement of the legacy placeholder identity + provisioning of the
 * env-configured MASTER_ADMIN identity, applied atomically in ONE transaction.
 *
 * This is the SINGLE, simplified operation for getting the official
 * MASTER_ADMIN director identity (contato@masterplayx.com.br — configured
 * via HOMOLOGACAO_MASTER_EMAIL / HOMOLOGACAO_MASTER_NAME /
 * HOMOLOGACAO_MASTER_PASSWORD) in place without the manual two-step dance
 * (retire legacy → provision) through separate workflows:
 *
 *   - Dry-run (read-only): validates the legacy placeholder state (strict
 *     identity, sessions/MFA/grants, migrations) AND the official identity
 *     state, and reports exactly what the combined operation WOULD do — zero
 *     writes.
 *   - Confirm (one transaction, rollback on any failure): the legacy
 *     placeholder is retired (grants revoked, status PENDING_VERIFICATION,
 *     audit — record preserved) and the official identity is provisioned or
 *     repaired (identity fields, initial credential while the mandatory
 *     change is incomplete, status, master_global grant — owner identity
 *     untouched, never used as a shortcut).
 *
 * Strict identity: the legacy retirement target is ALWAYS the placeholder
 * constant (assertLegacyRetirementTarget); the official identity is ALWAYS
 * the env-configured one (validateMasterEmail/assertMasterName/
 * assertMasterPassword) — a target that is the placeholder aborts with no
 * changes.
 *
 * No secrets are logged or emitted: the result reports statuses, ids, field
 * names, sessions/MFA counts and plans — never passwords or hashes.
 */
import { createDatabaseClient } from './client';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import {
  applyMasterProvisioningInTransaction,
  loadExistingAndGrant,
  planMasterProvisioning,
  getMasterRole,
  assertMigrationsApplied,
  assertMasterName,
  assertMasterPassword,
  validateMasterEmail,
} from './homologacao-provision';
import {
  applyLegacyRetirementInTransaction,
  assertLegacyRetirementTarget,
  type AppliedLegacyRetirement,
  type RetireLegacyResult,
} from './homologacao-retire-legacy';

export interface MasterAdminOptions {
  /** Administrator (neondb_owner) connection string — never logged. */
  adminUrl: string;
  /** Official director identity. Defaults to HOMOLOGACAO_MASTER_EMAIL. */
  email?: string;
  /** Official director name. Defaults to HOMOLOGACAO_MASTER_NAME. */
  name?: string;
  /** Initial password. Defaults to HOMOLOGACAO_MASTER_PASSWORD. */
  password?: string;
  /**
   * When true (default), performs the full read-only preflight and reports
   * exactly what the combined operation WOULD do, without any write.
   */
  dryRun?: boolean;
}

export interface MasterAdminResult {
  dryRun: boolean;
  /** Legacy placeholder retirement plan/result (never a write in dry-run mode). */
  legacy: RetireLegacyResult;
  /** Official MASTER_ADMIN identity plan/result. `userId` is null while the
   * identity does not exist yet (planned creation in dry-run mode). */
  master: {
    status: 'created' | 'updated' | 'unchanged';
    userId: string | null;
    changedFields: string[];
    sessionsRevoked: number;
    mfaRevoked: number;
    auditWritten: boolean;
    credentialRotated: boolean;
    dryRun: boolean;
  };
  /** True when at least one audit row was written (confirm mode only). */
  auditWritten: boolean;
  /** Human-readable notes for the operator (never credentials). */
  notes: string[];
}

interface LegacyPreflight {
  legacy: { id: string; status: string } | null;
  statusChanged: boolean;
  grants: Array<{ id: string; role: { code: string; scope: string }; organizerId: string | null }>;
  grantsToRevoke: number;
}

async function inspectLegacy(admin: PrismaClient | Prisma.TransactionClient, legacyEmail: string): Promise<LegacyPreflight> {
  const legacy = await admin.user.findUnique({ where: { emailNormalized: legacyEmail } });
  if (!legacy) {
    return { legacy: null, statusChanged: false, grants: [], grantsToRevoke: 0 };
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
  const grants = await admin.userRole.findMany({
    where: { userId: legacy.id, revokedAt: null },
    include: { role: true },
  });
  // Same strict identity contract as the standalone retirement command.
  for (const grant of grants) {
    if (grant.role.code !== 'master_global' || grant.role.scope !== 'GLOBAL') {
      throw new Error(
        `Legacy placeholder has a non-global or unexpected grant (role: ${grant.role.code}, scope: ${grant.role.scope}); no identity is changed`,
      );
    }
    if (grant.organizerId !== null) {
      throw new Error('Legacy placeholder has an organizer-scoped grant; no identity is changed');
    }
  }
  return {
    legacy: { id: legacy.id, status: legacy.status },
    statusChanged: legacy.status !== 'PENDING_VERIFICATION',
    grants,
    grantsToRevoke: grants.length,
  };
}

function masterDefaults(options: MasterAdminOptions): { email: string; name: string; password: string } {
  const rawEmail = options.email ?? process.env.HOMOLOGACAO_MASTER_EMAIL;
  if (!rawEmail) throw new Error('HOMOLOGACAO_MASTER_EMAIL is required for the Mission 3 combined master-admin operation');
  const rawName = options.name ?? process.env.HOMOLOGACAO_MASTER_NAME;
  if (!rawName) throw new Error('HOMOLOGACAO_MASTER_NAME is required for the Mission 3 combined master-admin operation');
  const rawPassword = options.password ?? process.env.HOMOLOGACAO_MASTER_PASSWORD;
  const password = assertMasterPassword(rawPassword);
  return { email: validateMasterEmail(rawEmail), name: assertMasterName(rawName), password };
}

function buildLegacyDryRun(preflight: LegacyPreflight): RetireLegacyResult {
  if (!preflight.legacy) {
    return {
      status: 'absent', userId: null, dryRun: true, grantsRevoked: 0, revokedGrants: [],
      auditWritten: false, changedFields: [],
      note: 'Legacy placeholder identity does not exist — nothing to retire.',
    };
  }
  if (!preflight.statusChanged && preflight.grantsToRevoke === 0) {
    return {
      status: 'unchanged', userId: preflight.legacy.id, dryRun: true, grantsRevoked: 0,
      revokedGrants: [], auditWritten: false, changedFields: [],
      note: 'Legacy placeholder is already retired (status PENDING_VERIFICATION, no sessions/grants/MFA) — nothing to do.',
    };
  }
  const changedFields: string[] = [];
  if (preflight.grantsToRevoke > 0) changedFields.push('role_grants_revoked');
  if (preflight.statusChanged) changedFields.push('status', 'updated_at'); // the DB trigger re-stamps it on any status change
  return {
    status: 'retired', userId: preflight.legacy.id, dryRun: true,
    grantsRevoked: preflight.grantsToRevoke,
    revokedGrants: preflight.grants.map((grant) => ({
      id: grant.id, roleCode: grant.role.code, scope: grant.role.scope, organizerId: grant.organizerId,
    })),
    auditWritten: false, changedFields,
    note: 'DRY-RUN — no changes will be applied; re-run with --confirm to authorize the legacy retirement.',
  };
}

function buildLegacyApplied(result: AppliedLegacyRetirement): RetireLegacyResult {
  if (result.status === 'absent') {
    return {
      status: 'absent', userId: null, dryRun: false, grantsRevoked: 0, revokedGrants: [],
      auditWritten: false, changedFields: [],
      note: 'Legacy placeholder identity does not exist — nothing to retire.',
    };
  }
  if (result.status === 'unchanged') {
    return {
      status: 'unchanged', userId: result.userId, dryRun: false, grantsRevoked: 0, revokedGrants: [],
      auditWritten: false, changedFields: [],
      note: 'Legacy placeholder is already retired — nothing to do.',
    };
  }
  return {
    status: 'retired', userId: result.userId, dryRun: false, grantsRevoked: result.grantsRevoked,
    revokedGrants: result.revokedGrants, auditWritten: result.auditWritten, changedFields: result.changedFields,
    note: 'Legacy placeholder retired: grants revoked, status PENDING_VERIFICATION, audit recorded.',
  };
}

/**
 * Read-only preflight (default) and the single-transaction combined
 * retirement + provisioning flow.
 */
export async function runMasterAdminOperation(options: MasterAdminOptions): Promise<MasterAdminResult> {
  // 1. Strict targets — never a mis-identification.
  const legacyEmail = assertLegacyRetirementTarget(undefined);
  const { email, name, password } = masterDefaults(options);
  if (email === legacyEmail) {
    throw new Error(
      'HOMOLOGACAO_MASTER_EMAIL must not point at the legacy placeholder — a distinct official identity is required for this operation',
    );
  }

  const notes: string[] = [];
  const admin = createDatabaseClient(options.adminUrl);
  try {
    await assertMigrationsApplied(admin);

    // 2. Legacy placeholder preflight (read-only) — same strict contract as
    // the standalone retirement command: strict target, sessions/MFA/grants.
    const legacyPreflight = await inspectLegacy(admin, legacyEmail);

    // 3. Official identity preflight — role, existing identity, unexpected
    // roles, grant, initial-credential plan.
    const role = await getMasterRole(admin);
    const { existing, grant } = await loadExistingAndGrant(admin, role, email);
    const plan = await planMasterProvisioning(role, existing, grant, { email, name, password });

    const legacyResult = buildLegacyDryRun(legacyPreflight);

    const masterPlanned: MasterAdminResult['master'] = {
      status: existing ? 'updated' : 'created',
      userId: existing ? existing.id : null,
      changedFields: plan.changed,
      sessionsRevoked: 0,
      mfaRevoked: 0,
      auditWritten: false,
      credentialRotated: false,
      dryRun: true,
    };
    if (existing && !plan.identityChanged && !plan.grantNeeded && !plan.statusChanged && !plan.credentialRepair) {
      masterPlanned.status = 'unchanged';
      masterPlanned.changedFields = [];
      masterPlanned.userId = existing.id;
      notes.push('Master identity already provisioned exactly — no write needed.');
    } else {
      notes.push(`Master identity: ${masterPlanned.status} (${plan.changed.length > 0 ? plan.changed.join(', ') : 'no planned changes'}).`);
    }

    // Fully no-op when both sides are already exactly right.
    const masterNoOp = existing
      && !plan.identityChanged && !plan.grantNeeded && !plan.statusChanged && !plan.credentialRepair;
    const legacyNoOp = legacyResult.status === 'absent' || legacyResult.status === 'unchanged';

    // 4. Dry-run: full read-only report, zero writes.
    if (options.dryRun !== false) {
      if (legacyResult.status === 'retired') {
        notes.push(`Legacy placeholder would be retired (${legacyResult.grantsRevoked} grant(s) revoked`
          + (legacyResult.changedFields.includes('status') ? '; status -> PENDING_VERIFICATION' : '') + ').');
      }
      if (legacyNoOp && masterNoOp) {
        notes.push('Everything is already provisioned and retired — nothing to do.');
      }
      return {
        dryRun: true,
        legacy: legacyResult,
        master: masterPlanned,
        auditWritten: false,
        notes: ['DRY-RUN — no changes were applied; re-run with --confirm to authorize the combined operation.', ...notes],
      };
    }

    // 5. Confirm: full no-op re-run is still reported as a clean no-op.
    if (legacyNoOp && masterNoOp) {
      return {
        dryRun: false,
        legacy: {
          status: legacyResult.status,
          userId: legacyResult.userId,
          dryRun: false,
          grantsRevoked: 0,
          revokedGrants: [],
          auditWritten: false,
          changedFields: [],
          note: 'Legacy placeholder is already retired or absent — nothing to do.',
        },
        master: {
          status: 'unchanged',
          userId: existing ? existing.id : null,
          changedFields: [],
          sessionsRevoked: 0,
          mfaRevoked: 0,
          auditWritten: false,
          credentialRotated: false,
          dryRun: false,
        },
        auditWritten: false,
        notes: ['Nothing to do — legacy placeholder already retired (or absent) and master identity already provisioned exactly.'],
      };
    }

    // 6. Confirm: ONE transaction — retirement first, then provisioning.
    const result = await admin.$transaction(async (tx: Prisma.TransactionClient) => {
      const legacyApplied = await applyLegacyRetirementInTransaction(tx, legacyEmail);
      const masterApplied = await applyMasterProvisioningInTransaction(tx, plan);
      return { legacy: legacyApplied, master: masterApplied };
    });

    // 7. Map the applied results for the auditable report.
    const master: MasterAdminResult['master'] = {
      status: masterNoOp ? 'unchanged' : result.master.status,
      userId: result.master.userId,
      changedFields: masterNoOp ? [] : result.master.changedFields,
      sessionsRevoked: 0,
      mfaRevoked: 0,
      auditWritten: masterNoOp ? false : result.master.auditWritten,
      credentialRotated: false,
      dryRun: false,
    };

    const auditWritten = result.legacy.auditWritten || master.auditWritten;

    if (result.legacy.status === 'retired') {
      notes.push(`Legacy placeholder retired (${result.legacy.grantsRevoked} grant(s) revoked; status -> PENDING_VERIFICATION).`);
    }
    notes.push(`Master identity applied: ${master.status} (${master.changedFields.length > 0 ? master.changedFields.join(', ') : 'no current changes'}).`);

    return {
      dryRun: false,
      legacy: buildLegacyApplied(result.legacy),
      master,
      auditWritten,
      notes,
    };
  } finally {
    await admin.$disconnect();
  }
}
