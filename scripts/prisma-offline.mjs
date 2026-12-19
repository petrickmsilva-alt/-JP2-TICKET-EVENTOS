import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'packages/database/package.json'));
const prismaPackage = require.resolve('prisma/package.json');
const cliPath = path.join(path.dirname(prismaPackage), 'build/index.js');
const sentinel = path.join(root, 'scripts/prisma-native-engine-sentinel.mjs');
const args = process.argv.slice(2);
if (args.length === 0) throw new Error('Usage: node scripts/prisma-offline.mjs <prisma-command> [args]');

const child = spawn(process.execPath, [cliPath, ...args], {
  cwd: path.join(root, 'packages/database'),
  stdio: 'inherit',
  env: {
    ...process.env,
    PRISMA_QUERY_ENGINE_LIBRARY: sentinel,
    PRISMA_QUERY_ENGINE_BINARY: sentinel,
    PRISMA_SCHEMA_ENGINE_BINARY: sentinel,
    PRISMA_MIGRATION_ENGINE_BINARY: sentinel,
    ...(process.env.PRISMA_OFFLINE_STRICT === '1'
      ? { PRISMA_ENGINES_MIRROR: 'http://127.0.0.1:9' }
      : {}),
  },
});
child.on('error', (error) => { throw error; });
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
