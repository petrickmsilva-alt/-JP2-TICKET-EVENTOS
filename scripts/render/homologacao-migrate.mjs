import {
  databaseModule, requiredEnv, runtimeConnectionString, withDatabaseSsl,
} from './shared.mjs';
import {
  classifyMigrationFailure, formatFailureLine, formatFailureSummary, formatSuccessSummary, writeStepSummary,
} from './neon-preflight-diagnostic.mjs';

// Mission 3 — controlled, additive migration of an EXISTING Neon JP2 database.
//
// Runs the Mission 3 compatibility flow: classify the existing database
// (empty / pending_compatible / already_current / rejected), validate the
// impact of the known pending migrations, apply only those pending migrations,
// and verify the effects actually present before reporting success. It never
// touches tables, rows or history beyond the pending migration itself and
// never re-applies completed migrations.
//
// Empty databases are deliberately NOT handled here — they belong to the
// legacy dedicated bootstrap (scripts/render/bootstrap.mjs).

function summaryMeta() {
  return {
    workflow: process.env.GITHUB_WORKFLOW ? `${process.env.GITHUB_WORKFLOW}` : undefined,
    runId: process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_RUN_ID}` : undefined,
    headSha: process.env.GITHUB_SHA ? `${process.env.GITHUB_SHA}` : undefined,
  };
}

async function homologacaoMigrate() {
  // 1. Homologação flags, with fail-closed semantics for any unexpected value.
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

  // 3. Connection configuration and Neon target identity validation, before
  // any connection, advisory or migration.
  const adminUrl = requiredEnv('DATABASE_URL');
  const runtimePassword = requiredEnv('RUNTIME_DATABASE_PASSWORD');
  const runtimeUrl = runtimeConnectionString(adminUrl, runtimePassword);
  const { assertNeonTargetUrlIdentity, assertNeonHomologacaoTarget } = databaseModule('homologacao-preflight');
  const { runControlledMigration } = databaseModule('homologacao-migration');

  assertNeonTargetUrlIdentity(adminUrl, runtimeUrl);
  // Live identity: direct host, neondb/neondb_owner/jp2_runtime, TLS.
  await assertNeonHomologacaoTarget(adminUrl, runtimeUrl);
  console.log('Neon homologação target verified: direct .neon.tech host, neondb/neondb_owner/jp2_runtime, verify-full.');

  // 4. Controlled migration flow — only the genuinely pending official
  // migrations, only after impact validation, never the legacy seed.
  const tlsAdminUrl = withDatabaseSsl(adminUrl);
  const report = await runControlledMigration({ adminUrl: tlsAdminUrl });

  if (report.status === 'already_current') {
    console.log('Homologação database is already current: no pending migrations.');
  } else {
    console.log('Homologação controlled migration applied:');
    console.log(JSON.stringify({ pending: report.pending, applied: report.applied }, null, 2));
  }
  return report;
}

homologacaoMigrate().then(
  (report) => {
    writeStepSummary(formatSuccessSummary(report, summaryMeta()));
  },
  (error) => {
    // Failure path: surface a specific, sanitized diagnosis and a Step Summary
    // so the failure is legible even when the raw Actions log is unavailable.
    // Never echo the DATABASE_URL, passwords, tokens or any credential.
    const diagnostic = classifyMigrationFailure(error);
    console.error(formatFailureLine(diagnostic));
    writeStepSummary(formatFailureSummary(diagnostic, summaryMeta()));
    process.exitCode = 1;
  },
);
