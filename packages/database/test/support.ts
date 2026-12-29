import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';

const require = createRequire(path.join(process.cwd(), 'package.json'));
const { default: EmbeddedPostgres } = require('embedded-postgres') as typeof import('embedded-postgres');
const { Client } = require('pg') as typeof import('pg');
const root = path.resolve(__dirname, '../../..');

export interface TestDatabase {
  adminUrl: string;
  runtimeUrl: string;
  stop(): Promise<void>;
}

async function availablePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a test port');
  const { port } = address;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function run(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  const child = spawn(command, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const code = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (value) => resolve(value ?? 1));
  });
  if (code !== 0) throw new Error(`Command failed (${code}): ${command} ${args.join(' ')}\n${stdout}\n${stderr}`);
}

export async function startTestDatabase(seed = true, migrate = true): Promise<TestDatabase> {
  const port = await availablePort();
  const databaseDir = path.join(root, '.data', `vitest-${process.pid}-${randomUUID()}`);
  const password = 'jp2_embedded_test';
  const adminUrl = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  const runtimeUrl = `postgresql://jp2_runtime:${password}@127.0.0.1:${port}/postgres`;
  const pg = new EmbeddedPostgres({
    databaseDir, user: 'postgres', password, port, persistent: false,
    autoRehydrateSymlinks: true, onLog: () => {}, onError: () => {},
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await pg.stop().catch(() => {});
    await rm(databaseDir, { recursive: true, force: true });
  };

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
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: adminUrl,
      RUNTIME_DATABASE_URL: runtimeUrl,
      AUTH_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      SEED_DEV_USERS: 'true',
      ENABLE_REAL_APPROVALS: 'false',
      PRISMA_OFFLINE_STRICT: '1',
    };
    await run('corepack', ['pnpm', '--filter', '@jp2/permissions', 'build'], env);
    if (migrate) await run(process.execPath, [path.join(root, 'scripts/prisma-offline.mjs'), 'migrate', 'deploy'], env);
    if (seed) await run('corepack', ['pnpm', '--filter', '@jp2/database', 'seed'], env);
    return { adminUrl, runtimeUrl, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
