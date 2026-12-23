import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'packages/database/package.json'));
const { default: EmbeddedPostgres } = require('embedded-postgres');
const { Client } = require('pg');
const args = process.argv.slice(2);
if (args.length === 0) throw new Error('Usage: node scripts/with-embedded-postgres.mjs <command> [args]');

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a test port');
  const { port } = address;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const port = await availablePort();
const databaseDir = path.join(root, '.data', `postgres-${process.pid}-${randomUUID()}`);
const password = 'jp2_embedded_test';
const adminUrl = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
const runtimeUrl = `postgresql://jp2_runtime:${password}@127.0.0.1:${port}/postgres`;
const pg = new EmbeddedPostgres({
  databaseDir,
  user: 'postgres',
  password,
  port,
  persistent: false,
  autoRehydrateSymlinks: true,
  onLog: () => {},
  onError: () => {},
});

let exitCode = 1;
try {
  await pg.initialise();
  await pg.start();
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  await client.query(`CREATE ROLE jp2_runtime LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`);
  await client.query('CREATE ROLE jp2_commerce_definer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS');
  await client.query('GRANT jp2_runtime TO jp2_commerce_definer');
  await client.query('GRANT jp2_commerce_definer TO postgres');
  await client.end();

  const child = spawn(args[0], args.slice(1), {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: adminUrl,
      RUNTIME_DATABASE_URL: runtimeUrl,
      AUTH_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      SEED_DEV_USERS: 'true',
      ENABLE_REAL_APPROVALS: 'false',
      PRISMA_OFFLINE_STRICT: '1',
    },
  });
  exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (signal) reject(new Error(`Child terminated by ${signal}`));
      else resolve(code ?? 1);
    });
  });
} finally {
  await pg.stop().catch(() => {});
  await rm(databaseDir, { recursive: true, force: true });
}
process.exitCode = exitCode;
