import {
  databaseModule, redact, requiredEnv, runtimeConnectionString, withDatabaseSsl,
} from './shared.mjs';

// Mission 3 — dedicated, operational retirement of the legacy homologação
// placeholder identity (master@masterplay.local).
//
// This command is NOT part of the normal provisioning flow and is NOT wired
// into render.yaml, bootstrap or the controlled workflow: it is a manual,
// one-shot operational step for the Mission 3 blockage.
//
//   - Default mode is a READ-ONLY preflight ("dry-run"): the report shows
//     exactly what the retirement would change, and no row is touched.
//   - The ONLY way to apply the retirement is to pass an explicit
//     `--confirm` flag — the manual authorization required by the mission.
//
// The official, env-configured identity is never the retirement target;
// the CLI refuses to run when HOMOLOGACAO_MASTER_EMAIL points at the legacy
// placeholder, and the library refuses any target that does not normalize
// to the placeholder constant, with zero writes on any abort.
//
// It requires: HOMOLOGACAO_MODE=true, ENABLE_REAL_APPROVALS=false,
// SEED_DEV_USERS=false, NODE_ENV=production (or RENDER=true),
// DATABASE_SSL=verify-full, NEON_EXPECTED_HOST and the admin/runtime
// connection configuration (same validation as the controlled provisioning
// command, so the Neon target is proven before any write).

async function homologacaoRetireLegacy() {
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

  // 3. The official director identity (env) must be distinct from the legacy
  // placeholder. Validate the format BEFORE any connection, network check or
  // retirement — an invalid address must never reach the Neon target check.
  // The retirement target is ALWAYS the placeholder constant.
  const { validateMasterEmail } = databaseModule('homologacao-provision');
  const { legacyHomologacaoMasterEmail } = databaseModule('homologacao-config');
  const masterEmail = validateMasterEmail(requiredEnv('HOMOLOGACAO_MASTER_EMAIL'));
  if (masterEmail === legacyHomologacaoMasterEmail) {
    throw new Error(
      'HOMOLOGACAO_MASTER_EMAIL must not point at the legacy placeholder — a distinct official identity is required for this command',
    );
  }

  // 4. Connection configuration and Neon target identity validation, before
  // any connection, read-only check or identity change.
  const adminUrl = requiredEnv('DATABASE_URL');
  const runtimePassword = requiredEnv('RUNTIME_DATABASE_PASSWORD');
  const runtimeUrl = runtimeConnectionString(adminUrl, runtimePassword);
  const { assertNeonTargetUrlIdentity, assertNeonHomologacaoTarget } = databaseModule('homologacao-preflight');
  const { retireLegacyPlaceholder } = databaseModule('homologacao-retire-legacy');

  assertNeonTargetUrlIdentity(adminUrl, runtimeUrl);
  await assertNeonHomologacaoTarget(adminUrl, runtimeUrl);
  console.log('Neon homologação target verified: direct .neon.tech host, neondb/neondb_owner/jp2_runtime, verify-full.');

  // 5. Retire the legacy placeholder. Dry-run by default; --confirm applies.
  const confirm = process.argv.includes('--confirm');
  const report = await retireLegacyPlaceholder({ adminUrl: withDatabaseSsl(adminUrl), dryRun: !confirm });

  console.log('Legacy placeholder retirement report:');
  console.log(JSON.stringify({
    target: 'legacy placeholder (master@masterplay.local)',
    status: report.status,
    userId: report.userId,
    dryRun: confirm ? false : true,
    grantsRevoked: report.grantsRevoked,
    revokedGrants: report.revokedGrants,
    auditWritten: report.auditWritten,
    changedFields: report.changedFields,
    note: report.note,
  }, null, 2));
  if (!confirm) {
    console.error('');
    console.error('DRY-RUN — no changes were applied. Re-run with --confirm to authorize the retirement.');
  }
}

homologacaoRetireLegacy().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : 'Legacy retirement failed'));
  process.exitCode = 1;
});
