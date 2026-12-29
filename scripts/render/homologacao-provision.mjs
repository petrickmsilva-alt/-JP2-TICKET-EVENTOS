import {
  databaseModule, redact, requiredEnv, runtimeConnectionString, withDatabaseSsl,
} from './shared.mjs';

// Mission 3 — one-shot, idempotent MASTER_ADMIN provisioning for the existing
// Neon JP2 database.
//
// Provisions ONLY the env-configured master_global director identity (no
// tenant, event, organizer, synthetic-user or other data). Re-run after the
// controlled migration command; it is safe to repeat — an already-provisioned
// identity is a no-op. The legacy placeholder is never deleted or retired by
// this command: it is preserved as-is, and if it is still live the command
// aborts without changes.

async function homologacaoProvision() {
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
  const masterEmail = requiredEnv('HOMOLOGACAO_MASTER_EMAIL');
  const masterName = requiredEnv('HOMOLOGACAO_MASTER_NAME');
  const masterPassword = requiredEnv('HOMOLOGACAO_MASTER_PASSWORD');

  // 4. Connection configuration and Neon target identity validation, before
  // any connection, seed, migration or identity change.
  const adminUrl = requiredEnv('DATABASE_URL');
  const runtimePassword = requiredEnv('RUNTIME_DATABASE_PASSWORD');
  const runtimeUrl = runtimeConnectionString(adminUrl, runtimePassword);
  const { assertNeonTargetUrlIdentity, assertNeonHomologacaoTarget } = databaseModule('homologacao-preflight');
  const { provisionMissionAdmin } = databaseModule('homologacao-provision');

  assertNeonTargetUrlIdentity(adminUrl, runtimeUrl);
  // Live identity: direct host, neondb/neondb_owner/jp2_runtime, TLS.
  await assertNeonHomologacaoTarget(adminUrl, runtimeUrl);
  console.log('Neon homologação target verified: direct .neon.tech host, neondb/neondb_owner/jp2_runtime, verify-full.');

  // 5. One-shot provisioning — idempotent, identity-only.
  const tlsAdminUrl = withDatabaseSsl(adminUrl);
  const report = await provisionMissionAdmin({
    adminUrl: tlsAdminUrl,
    email: masterEmail,
    name: masterName,
    password: masterPassword,
  });
  console.log('Homologação MASTER_ADMIN provisioning report:');
  console.log(JSON.stringify({
    status: report.status,
    userId: report.userId,
    changedFields: report.changedFields,
    sessionsRevoked: report.sessionsRevoked,
    mfaRevoked: report.mfaRevoked,
    auditWritten: report.auditWritten,
    credentialRotated: report.credentialRotated,
  }, null, 2));
}

homologacaoProvision().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : 'MASTER_ADMIN provisioning failed'));
  process.exitCode = 1;
});
