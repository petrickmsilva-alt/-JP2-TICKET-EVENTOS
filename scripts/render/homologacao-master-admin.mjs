import {
  databaseModule, redact, requiredEnv, runtimeConnectionString, withDatabaseSsl,
} from './shared.mjs';

// Mission 3 — combined, controlled, idempotent operational flow:
// retirement of the legacy placeholder identity + provisioning of the
// env-configured MASTER_ADMIN identity.
//
// ONE command, ONE transaction, ONE auditable result. The legacy retirement
// logic (strict target, sessions/MFA/grant checks, audit, idempotency) comes
// from PR #14; the provisioning logic comes from the existing MASTER_ADMIN
// flow — both are applied together in a single transaction with rollback.
//
//   - Default mode is a READ-ONLY preflight ("dry-run"): the report shows
//     exactly what the combined operation would do — zero writes.
//   - The ONLY way to apply the combined operation is an explicit
//     `--confirm` — the manual authorization required by the mission.
//
// It requires: HOMOLOGACAO_MODE=true, ENABLE_REAL_APPROVALS=false,
// SEED_DEV_USERS=false, NODE_ENV=production (or RENDER=true),
// DATABASE_SSL=verify-full, NEON_EXPECTED_HOST, the admin/runtime connection
// configuration, plus the official director identity (env only):
// HOMOLOGACAO_MASTER_EMAIL / HOMOLOGACAO_MASTER_NAME / HOMOLOGACAO_MASTER_PASSWORD.
//
// No secrets are printed: the report carries statuses, user ids, field names
// and plans — never passwords, hashes or connection strings.

async function homologacaoMasterAdmin() {
  // 1. Homologação flags, fail-closed for any unexpected value.
  if (process.env.HOMOLOGACAO_MODE !== 'true') {
    throw new Error('HOMOLOGACAO_MODE=true is required for the Neon-backed homologação');
  }
  if (process.env.ENABLE_REAL_APPROVALS !== 'false') {
    throw new Error('ENABLE_REAL_APPROVALS=false is required for the Neon-backed homologação');
  }
  if (process.env.SEED_DEV_USERS !== undefined && process.env.SEED_DEV_USERS !== 'false') {
    throw new Error('SEED_DEV_USERS=false (or unset) is required for the Neon-backed homologação');
  }
  if (process.env.NODE_ENV !== 'production' && process.env.RENDER !== 'true') {
    throw new Error('NODE_ENV=production (or RENDER=true) is required for this command');
  }

  // 2. TLS must be verify-full.
  const sslMode = requiredEnv('DATABASE_SSL');
  if (sslMode !== 'verify-full') {
    throw new Error('DATABASE_SSL must be verify-full for the Neon-backed homologação');
  }

  // 3. Director identity: env only, never a placeholder fallback.
  // Validate format/strictness BEFORE any connection, network check or
  // retirement — an invalid identity must never reach the Neon target
  // validation or the retirement transaction.
  const { validateMasterEmail, assertMasterName, assertMasterPassword } = databaseModule('homologacao-provision');
  const { legacyHomologacaoMasterEmail } = databaseModule('homologacao-config');
  const masterEmail = validateMasterEmail(requiredEnv('HOMOLOGACAO_MASTER_EMAIL'));
  const masterName = assertMasterName(requiredEnv('HOMOLOGACAO_MASTER_NAME'));
  const masterPassword = assertMasterPassword(requiredEnv('HOMOLOGACAO_MASTER_PASSWORD'));

  // The official identity must be distinct from the legacy placeholder —
  // fail closed before any connection or validation.
  if (masterEmail === legacyHomologacaoMasterEmail) {
    throw new Error(
      'HOMOLOGACAO_MASTER_EMAIL must not point at the legacy placeholder — a distinct official identity is required for this command',
    );
  }

  // 4. Connection configuration and Neon target identity validation, before
  // any connection, preflight, retirement or identity change.
  const adminUrl = requiredEnv('DATABASE_URL');
  const runtimePassword = requiredEnv('RUNTIME_DATABASE_PASSWORD');
  const runtimeUrl = runtimeConnectionString(adminUrl, runtimePassword);
  const { assertNeonTargetUrlIdentity, assertNeonHomologacaoTarget } = databaseModule('homologacao-preflight');
  const { runMasterAdminOperation } = databaseModule('homologacao-master-admin');

  assertNeonTargetUrlIdentity(adminUrl, runtimeUrl);
  await assertNeonHomologacaoTarget(adminUrl, runtimeUrl);
  console.log('Neon homologação target verified: direct .neon.tech host, neondb/neondb_owner/jp2_runtime, verify-full.');

  // 5. Combined operation — dry-run by default, --confirm applies.
  const confirm = process.argv.includes('--confirm');
  const report = await runMasterAdminOperation({
    adminUrl: withDatabaseSsl(adminUrl),
    email: masterEmail,
    name: masterName,
    password: masterPassword,
    dryRun: !confirm,
  });

  console.log('Combined legacy-retirement + MASTER_ADMIN provisioning report:');
  console.log(JSON.stringify({
    dryRun: report.dryRun,
    target: {
      email: masterEmail,
      legacyRetirement: report.legacy,
      masterIdentity: report.master,
    },
    auditWritten: report.auditWritten,
    notes: report.notes,
  }, null, 2));

  if (!confirm) {
    console.error('');
    console.error('DRY-RUN — no changes were applied. Re-run with --confirm to authorize the combined operation.');
  }
}

homologacaoMasterAdmin().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : 'Combined master-admin operation failed'));
  process.exitCode = 1;
});
