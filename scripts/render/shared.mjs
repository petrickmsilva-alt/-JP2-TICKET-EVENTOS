import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const databaseRequire = createRequire(path.join(root, 'packages/database/package.json'));

export function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

// Keep preflight independent of dist/, which does not exist in a clean build.
// The TypeScript equivalent is exercised against the same TLS-only harness.
export function withDatabaseSsl(connectionString, mode = process.env.DATABASE_SSL) {
  if (!mode) return connectionString;
  if (!['disable', 'require', 'no-verify', 'verify-full'].includes(mode)) {
    throw new Error('DATABASE_SSL must be one of: disable, require, no-verify, verify-full');
  }
  const url = new URL(connectionString);
  if (!['postgresql:', 'postgres:'].includes(url.protocol)) {
    throw new Error('DATABASE_URL must use postgresql:// or postgres://');
  }
  url.searchParams.delete('ssl');
  url.searchParams.delete('uselibpqcompat');
  url.searchParams.set('sslmode', mode);
  if (mode === 'require') url.searchParams.set('uselibpqcompat', 'true');
  return url.toString();
}

export function runtimeConnectionString(adminConnectionString, password) {
  if (password.length < 16 || password.length > 128) {
    throw new Error('RUNTIME_DATABASE_PASSWORD must contain between 16 and 128 characters');
  }
  const url = new URL(adminConnectionString);
  if (!['postgresql:', 'postgres:'].includes(url.protocol)) {
    throw new Error('DATABASE_URL must use postgresql:// or postgres://');
  }
  if (!url.hostname) throw new Error('DATABASE_URL must include a database host');
  url.username = 'jp2_runtime';
  // Encode the raw password explicitly: the WHATWG URL password setter does not
  // percent-encode `%`, which corrupts the round-trip through pg-connection-string
  // for any password containing characters the setter leaves unencoded.
  url.password = encodeURIComponent(password);
  return url.toString();
}

export function databaseModule(name) {
  return databaseRequire(path.join(root, 'packages/database/dist', `${name}.js`));
}

export function secrets(env = process.env) {
  const values = [
    env.DATABASE_URL,
    env.RUNTIME_DATABASE_URL,
    env.RUNTIME_DATABASE_PASSWORD,
    env.HOMOLOGACAO_MASTER_PASSWORD,
    env.HOMOLOGACAO_TOTP_SECRET,
    env.AUTH_ENCRYPTION_KEY,
  ].filter(Boolean);
  for (const key of ['DATABASE_URL', 'RUNTIME_DATABASE_URL']) {
    if (!env[key]) continue;
    try {
      const url = new URL(env[key]);
      if (url.password) values.push(url.password, decodeURIComponent(url.password));
    } catch { /* The original connection string is already redacted. */ }
  }
  return [...new Set(values)];
}

export function redact(value, env = process.env) {
  let text = String(value);
  for (const secret of secrets(env)) text = text.split(secret).join('[redacted]');
  return text;
}

export async function run(command, args, options = {}) {
  const env = options.env ?? process.env;
  const child = spawn(command, args, {
    cwd: options.cwd ?? root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (value, signal) => {
      if (signal) reject(new Error(`Command terminated by ${signal}`));
      else resolve(value ?? 1);
    });
  });
  if (stdout && !options.silent && (!options.quiet || code !== 0)) process.stdout.write(redact(stdout, env));
  if (stderr && !options.silent && (!options.quiet || code !== 0)) process.stderr.write(redact(stderr, env));
  if (code !== 0) {
    const error = new Error(`Command failed (${code}): ${command} ${args.join(' ')}`);
    error.stdout = stdout;
    error.stderr = stderr;
    throw error;
  }
}

export function startChild(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd ?? root,
    env: options.env ?? process.env,
    stdio: 'inherit',
  });
  const forward = (signal) => { if (child.exitCode === null && child.signalCode === null) child.kill(signal); };
  process.on('SIGTERM', () => forward('SIGTERM'));
  process.on('SIGINT', () => forward('SIGINT'));
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (signal) process.kill(process.pid, signal);
      else resolve(code ?? 1);
    });
  });
}

export function port(value, fallback) {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) throw new Error('PORT is invalid');
  return parsed;
}
