import path from 'node:path';
import {
  databaseModule, databaseRequire, redact, requiredEnv, root, run, withDatabaseSsl,
} from './shared.mjs';

async function bootstrap() {
  if (process.env.SEED_DEV_USERS === 'true') {
    throw new Error('SEED_DEV_USERS=true is forbidden in the Render bootstrap');
  }
  if (process.env.DEMO_SEED === 'true' && process.env.DEMO_MODE !== 'true') {
    throw new Error('DEMO_SEED=true requires DEMO_MODE=true');
  }
  if (process.env.DEMO_MODE === 'true' && process.env.ENABLE_REAL_APPROVALS === 'true') {
    throw new Error('DEMO_MODE=true requires ENABLE_REAL_APPROVALS=false');
  }

  const sslMode = requiredEnv('DATABASE_SSL');
  if (!['disable', 'require', 'no-verify', 'verify-full'].includes(sslMode)) {
    throw new Error('DATABASE_SSL must be disable, require, no-verify or verify-full');
  }
  if ((process.env.RENDER === 'true' || process.env.NODE_ENV === 'production') && sslMode === 'disable') {
    throw new Error('Render/production bootstrap forbids plaintext PostgreSQL connections');
  }

  const adminUrl = requiredEnv('DATABASE_URL');
  const runtimePassword = requiredEnv('RUNTIME_DATABASE_PASSWORD');
  requiredEnv('AUTH_ENCRYPTION_KEY');
  const { runtimeConnectionString } = databaseModule('connection');
  const { ensureRuntimeRole } = databaseModule('runtime-role');
  const {
    assertDedicatedDemoDatabase, initializeDemoDatabaseMarker,
  } = process.env.DEMO_SEED === 'true' ? databaseModule('demo-preflight') : {};
  const runtimeUrl = runtimeConnectionString(adminUrl, runtimePassword);
  const env = {
    ...process.env,
    DATABASE_URL: adminUrl,
    RUNTIME_DATABASE_URL: runtimeUrl,
    SEED_DEV_USERS: 'false',
    PRISMA_OFFLINE_STRICT: '1',
  };

  const { Client } = databaseRequire('pg');
  const lockClient = new Client({ connectionString: withDatabaseSsl(adminUrl) });
  await lockClient.connect();
  let locked = false;
  try {
    await lockClient.query('SELECT pg_advisory_lock(841917231)');
    locked = true;
    await ensureRuntimeRole(adminUrl, runtimePassword);
    console.log('Runtime role jp2_runtime verified with RLS-compatible attributes and explicit TLS.');
    // Fail closed before Prisma or the base seed can write to a shared/partial DB.
    if (assertDedicatedDemoDatabase) {
      await assertDedicatedDemoDatabase(adminUrl, runtimeUrl, requiredEnv('AUTH_ENCRYPTION_KEY'));
    }
    await run(process.execPath, [path.join(root, 'scripts/prisma-offline.mjs'), 'migrate', 'deploy'], { env });
    if (initializeDemoDatabaseMarker) {
      const created = await initializeDemoDatabaseMarker(adminUrl, runtimeUrl, requiredEnv('AUTH_ENCRYPTION_KEY'));
      console.log(created ? 'Dedicated demo database marker initialized before any seed.' : 'Dedicated demo database marker verified.');
    }
    await run(process.execPath, [path.join(root, 'packages/database/dist/seed.js')], { env });
    if (process.env.DEMO_SEED === 'true') {
      await run(process.execPath, [path.join(root, 'packages/database/dist/demo-seed.js')], { env });
    }
    console.log('Render bootstrap completed: migrations and additive fictitious seed are current.');
  } finally {
    if (locked) await lockClient.query('SELECT pg_advisory_unlock(841917231)').catch(() => {});
    await lockClient.end();
  }
}

bootstrap().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : 'Render bootstrap failed'));
  process.exitCode = 1;
});
