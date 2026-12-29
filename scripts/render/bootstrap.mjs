import path from 'node:path';
import {
  databaseModule, databaseRequire, redact, requiredEnv, root, run, withDatabaseSsl,
} from './shared.mjs';

async function bootstrap() {
  // 1-2. Homologação flags, with fail-closed semantics for any unexpected value.
  if (process.env.HOMOLOGACAO_MODE !== 'true') {
    throw new Error('HOMOLOGACAO_MODE=true is required for the Neon-backed homologação');
  }
  if (process.env.HOMOLOGACAO_SEED !== 'true') {
    throw new Error('HOMOLOGACAO_SEED=true is required for the Neon-backed homologação');
  }
  if (process.env.ENABLE_REAL_APPROVALS !== 'false') {
    throw new Error('ENABLE_REAL_APPROVALS=false is required for the Neon-backed homologação');
  }
  if (process.env.SEED_DEV_USERS !== 'false') {
    throw new Error('SEED_DEV_USERS=false is required for the Neon-backed homologação');
  }

  // 3. TLS must be verify-full: disable/require/no-verify are never acceptable.
  const sslMode = requiredEnv('DATABASE_SSL');
  if (sslMode !== 'verify-full') {
    throw new Error('DATABASE_SSL must be verify-full for the Neon-backed homologação');
  }

  // 4. Connection configuration and runtime credential derivation.
  const adminUrl = requiredEnv('DATABASE_URL');
  const runtimePassword = requiredEnv('RUNTIME_DATABASE_PASSWORD');
  requiredEnv('AUTH_ENCRYPTION_KEY');

  const { runtimeConnectionString } = databaseModule('connection');
  const { ensureRuntimeRole } = databaseModule('runtime-role');
  const {
    assertNeonHomologacaoTarget, assertDedicatedHomologacaoDatabase, initializeHomologacaoDatabaseMarker,
  } = databaseModule('homologacao-preflight');

  const runtimeUrl = runtimeConnectionString(adminUrl, runtimePassword);

  // 5. Neon target identity validation, before any lock, check, migration or seed.
  await assertNeonHomologacaoTarget(adminUrl, runtimeUrl);
  console.log('Neon homologação target verified: direct .neon.tech host, neondb/neondb_owner/jp2_runtime, verify-full.');

  const env = {
    ...process.env,
    DATABASE_URL: adminUrl,
    RUNTIME_DATABASE_URL: runtimeUrl,
    SEED_DEV_USERS: 'false',
    PRISMA_OFFLINE_STRICT: '1',
  };

  const { Client } = databaseRequire('pg');

  // Mission 3: distinguish the existing-database cases BEFORE the dedicated
  // empty-database check. Empty databases remain the Mission 2 flow. A
  // compatible existing JP2 database (official history, known pending
  // migrations) belongs to the controlled migration command — the dedicated
  // bootstrap never applies pending migrations. Anything else falls through
  // to the Mission 2 dedicated check unchanged (C stays blocked).
  const { analyzeMigrationState } = databaseModule('homologacao-migration');
  const inspectClient = new Client({ connectionString: withDatabaseSsl(adminUrl) });
  await inspectClient.connect();
  try {
    const verdict = await analyzeMigrationState(inspectClient);
    if (verdict.kind === 'pending_compatible') {
      throw new Error(
        `Existing JP2 database with ${verdict.pending.length} pending migration(s) (${verdict.pending.join(', ')}). `
        + 'The controlled migration command (scripts/render/homologacao-migrate.mjs) applies those migrations; '
        + 'the dedicated bootstrap is for empty databases.',
      );
    }
    // Already current falls through to the Mission 2 dedicated check below:
    // analyzeMigrationState verifies the full schema, history and declared
    // effects before returning already_current — any drift becomes a
    // "rejected" verdict here and the Mission 2 dedicated check rejects with
    // the unchanged C-class result. A dedicated, marker-verified database may
    // continue normally; anything else (real data) is rejected as C — unchanged.
  } finally {
    await inspectClient.end().catch(() => {});
  }

  const lockClient = new Client({ connectionString: withDatabaseSsl(adminUrl) });
  await lockClient.connect();
  let locked = false;
  try {
    // 6. Serialize start-of-record operations; validate roles only after identity.
    await lockClient.query('SELECT pg_advisory_lock(841917231)');
    locked = true;
    await ensureRuntimeRole(adminUrl, runtimePassword);
    console.log('Runtime role jp2_runtime verified with RLS-compatible attributes and explicit TLS.');
    // 7. Fail closed before Prisma or the base seed can write to a shared/partial DB.
    //    'adopt' means the database is valid but unmarked: migrations and the
    //    controlled marker adoption happen after this point, never before.
    const state = await assertDedicatedHomologacaoDatabase(adminUrl, runtimeUrl, requiredEnv('AUTH_ENCRYPTION_KEY'));
    if (state === 'empty') {
      console.log('Homologação database is empty; migrations will create it.');
    } else if (state === 'adopt') {
      console.log('Homologação database is valid and unmarked; marker will be adopted after migrations.');
    } else {
      console.log('Homologação database marker verified.');
    }
    // 8. Prisma migrations.
    await run(process.execPath, [path.join(root, 'scripts/prisma-offline.mjs'), 'migrate', 'deploy'], { env });
    // 9. Keyed marker, after migrations and before any seed.
    const created = await initializeHomologacaoDatabaseMarker(adminUrl, runtimeUrl, requiredEnv('AUTH_ENCRYPTION_KEY'));
    console.log(created ? 'Dedicated homologação database marker initialized before any seed.' : 'Dedicated homologação database marker verified.');
    // 10. Base seed and synthetic homologação seed.
    await run(process.execPath, [path.join(root, 'packages/database/dist/seed.js')], { env });
    await run(process.execPath, [path.join(root, 'packages/database/dist/homologacao-seed.js')], { env });
    console.log('Render bootstrap completed: migrations and additive homologação seed are current.');
  } finally {
    if (locked) await lockClient.query('SELECT pg_advisory_unlock(841917231)').catch(() => {});
    await lockClient.end();
  }
}

bootstrap().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : 'Render bootstrap failed'));
  process.exitCode = 1;
});
