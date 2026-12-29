import path from 'node:path';
import { existsSync } from 'node:fs';
import { databaseModule, redact, requiredEnv, root, startChild } from './shared.mjs';

async function start() {
  if (process.env.NODE_ENV !== 'production') {
    throw new Error('Render API start requires NODE_ENV=production; refusing to lower environment guards');
  }
  if (process.env.SEED_DEV_USERS !== undefined && process.env.SEED_DEV_USERS !== 'false') {
    throw new Error('SEED_DEV_USERS must be absent or "false" at runtime');
  }
  if (process.env.HOMOLOGACAO_MODE === 'true' && process.env.ENABLE_REAL_APPROVALS === 'true') {
    throw new Error('HOMOLOGACAO_MODE=true requires ENABLE_REAL_APPROVALS=false');
  }
  if (!['require', 'no-verify', 'verify-full'].includes(process.env.DATABASE_SSL)) {
    throw new Error('Production API requires explicit DATABASE_SSL=require, no-verify or verify-full; plaintext is forbidden');
  }

  let runtimeUrl = process.env.RUNTIME_DATABASE_URL;
  if (!runtimeUrl) {
    const adminUrl = requiredEnv('DATABASE_URL');
    const runtimePassword = requiredEnv('RUNTIME_DATABASE_PASSWORD');
    const { runtimeConnectionString } = databaseModule('connection');
    runtimeUrl = runtimeConnectionString(adminUrl, runtimePassword);
  }
  const entry = path.join(root, 'apps/api/dist/main.js');
  if (!existsSync(entry)) throw new Error('API build is missing; run the Render build command first');

  const env = { ...process.env, RUNTIME_DATABASE_URL: runtimeUrl };
  // The web process receives only the least-privilege runtime credential.
  delete env.DATABASE_URL;
  delete env.RUNTIME_DATABASE_PASSWORD;
  delete env.HOMOLOGACAO_MASTER_PASSWORD;
  delete env.HOMOLOGACAO_TOTP_SECRET;
  delete env.HOMOLOGACAO_SEED;
  delete env.SEED_DEV_USERS;
  process.exitCode = await startChild(process.execPath, [entry], { env });
}

start().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : 'API start failed'));
  process.exitCode = 1;
});
