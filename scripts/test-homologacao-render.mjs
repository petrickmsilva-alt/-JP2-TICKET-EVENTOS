/**
 * Offline contract tests for the Neon homologação topology.
 *
 * This harness performs NO network access: it never creates a pg client,
 * never opens a socket, connects to no host and attempts no connection.
 * It proves the contract between render.yaml, scripts/render/bootstrap.mjs
 * and packages/database/src/homologacao-preflight.ts:
 *
 *   1. DATABASE_SSL=require (and any non-verify-full mode) is rejected.
 *   2. A NEON_EXPECTED_HOST that diverges from the connection host is rejected.
 *   3. A Neon pooler endpoint is rejected.
 *   4. A wrong database is rejected.
 *   5. A wrong admin or runtime user is rejected.
 *   6. Unsafe bootstrap flags are rejected by the real bootstrap.
 *   7. Migrations/seeds are blocked whenever identity validation fails.
 *   8. A correctly formed Neon configuration passes the offline validation.
 *
 * Certificate validation and live connectivity against the real Neon
 * endpoint are deliberately NOT performed here: they depend on a later,
 * unauthorized remote step and are out of scope for this offline harness.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, mkdtempSync, rmSync, readFileSync as readSummaryFile } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { databaseModule, redact, root } from './render/shared.mjs';

const { assertNeonTargetUrlIdentity, neonExpectedAdminRole, neonExpectedRuntimeRole } = databaseModule('homologacao-preflight');

const approvedHost = 'ep-odd-hat-bmsxaab4.c-18.us-east-1.aws.neon.tech';
const approvedDatabase = 'neondb';
const fakeAdminPassword = 'offline-fake-admin-password-0000000000';
const fakeRuntimePassword = 'offline-fake-runtime-password-00000';

const harnessEnvBackup = {};
function setEnv(name, value) {
  if (!(name in harnessEnvBackup)) harnessEnvBackup[name] = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
function restoreEnv() {
  for (const [name, value] of Object.entries(harnessEnvBackup)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  for (const name of Object.keys(harnessEnvBackup)) delete harnessEnvBackup[name];
}

function bootstrapEnv(overrides = {}) {
  return {
    ...process.env,
    NODE_ENV: 'production',
    RENDER: 'true',
    HOMOLOGACAO_MODE: 'true',
    HOMOLOGACAO_SEED: 'true',
    ENABLE_REAL_APPROVALS: 'false',
    SEED_DEV_USERS: 'false',
    DATABASE_SSL: 'verify-full',
    NEON_EXPECTED_HOST: approvedHost,
    DATABASE_URL: `postgresql://neondb_owner:${fakeAdminPassword}@${approvedHost}/neondb?sslmode=verify-full`,
    RUNTIME_DATABASE_PASSWORD: fakeRuntimePassword,
    AUTH_ENCRYPTION_KEY: Buffer.from('offline-fake-32-byte-key-material-00000000').toString('base64'),
    ...overrides,
  };
}

function makeAdminUrl(overrides = {}) {
  const host = overrides.host ?? approvedHost;
  const database = overrides.database ?? approvedDatabase;
  const user = overrides.user ?? neonExpectedAdminRole;
  return `postgresql://${encodeURIComponent(user)}:${fakeAdminPassword}@${host}/${database}?sslmode=verify-full`;
}
function makeRuntimeUrl(overrides = {}) {
  const host = overrides.host ?? approvedHost;
  const database = overrides.database ?? approvedDatabase;
  const user = overrides.user ?? neonExpectedRuntimeRole;
  return `postgresql://${encodeURIComponent(user)}:${fakeRuntimePassword}@${host}/${database}?sslmode=verify-full`;
}

async function captureChild(args, env, { timeoutMs = 30_000 } = {}) {
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const capture = (chunk) => { output = `${output}${chunk}`.slice(-12_000); };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (value, signal) => resolve(signal ? -1 : (value ?? 1)));
  });
  clearTimeout(timer);
  return { code, output: redact(output, env) };
}

const failures = [];
function pass(name) { console.log(`  PASS ${name}`); }
function fail(name, detail) { failures.push(`${name}: ${detail}`); console.error(`  FAIL ${name}: ${detail}`); }
function check(name, fn) {
  try { fn(); pass(name); } catch (error) { fail(name, error instanceof Error ? error.message : String(error)); }
}
async function checkAsync(name, fn) {
  try { await fn(); pass(name); } catch (error) { fail(name, error instanceof Error ? error.message : String(error)); }
}

function expectThrowMessage(fn, matcher, message) {
  let threw = false;
  let got = '';
  try { fn(); } catch (error) {
    threw = true;
    got = error instanceof Error ? error.message : String(error);
  }
  if (!threw) throw new Error(message);
  if (!got.includes(matcher)) throw new Error(`${message} (got: ${got})`);
}

async function runBootstrap(env) {
  return captureChild([path.join(root, 'scripts/render/bootstrap.mjs')], env);
}

function assertRefusal(code, output, expectedMessage, label) {
  if (code === 0) throw new Error('bootstrap unexpectedly succeeded; no connection may happen from these cases');
  if (!output.includes(expectedMessage)) throw new Error(`bootstrap output missing expected refusal "${expectedMessage}" (${label})\n${output.slice(-2_000)}`);
  if (/migrate|seed\.js|homologacao-seed\.js|bootstrap completed/i.test(output)) {
    throw new Error('bootstrap must not reach migrations or seeds when refused');
  }
}

async function main() {
  try {
    await runSuite();
  } finally {
    restoreEnv();
  }
}

async function runSuite() {
  console.log('Offline Neon homologação contract tests (no network, no sockets, no live connection).');
  console.log('Explicitly not asserted here: certificate validation and live connectivity against the real Neon endpoint.');

  // --- Static contract: blueprint carries the Neon topology, never a Render Postgres.
  check('blueprint declares the approved direct Neon host, verify-full TLS and no Render Postgres', () => {
    const blueprint = readFileSync(path.join(root, 'render.yaml'), 'utf8');
    if (/^databases:/m.test(blueprint)) throw new Error('render.yaml declares a databases: block');
    if (!blueprint.includes('key: NEON_EXPECTED_HOST')) throw new Error('render.yaml is missing NEON_EXPECTED_HOST');
    if (!blueprint.includes(`value: ${approvedHost}`)) throw new Error('render.yaml NEON_EXPECTED_HOST is not the approved direct host');
    if (!blueprint.includes('value: verify-full')) throw new Error('render.yaml is missing DATABASE_SSL verify-full');
    if (/DATABASE_SSL, value: require/.test(blueprint)) throw new Error('render.yaml still sets DATABASE_SSL=require');
    if (/fromDatabase|jp2-homologacao-db|jp2_admin/.test(blueprint)) throw new Error('render.yaml references a Render Postgres resource');
    if (/-pooler/i.test(blueprint)) throw new Error('render.yaml references a pooler endpoint');
    const offMatches = (blueprint.match(/autoDeployTrigger:\s*"?off"?/g) ?? []).length;
    if (offMatches !== 2) throw new Error('both services must keep autoDeployTrigger off');
  });

  // --- Structural rejection: offline URL/identity validation.
  setEnv('DATABASE_SSL', 'require');
  setEnv('NEON_EXPECTED_HOST', approvedHost);
  check('DATABASE_SSL=require is rejected', () => {
    expectThrowMessage(
      () => assertNeonTargetUrlIdentity(makeAdminUrl(), makeRuntimeUrl()),
      'DATABASE_SSL must be verify-full',
      'expected DATABASE_SSL=require to be rejected',
    );
  });
  for (const mode of ['disable', 'no-verify', 'bogus']) {
    setEnv('DATABASE_SSL', mode);
    check(`DATABASE_SSL=${mode} is rejected`, () => {
      expectThrowMessage(
        () => assertNeonTargetUrlIdentity(makeAdminUrl(), makeRuntimeUrl()),
        'DATABASE_SSL must be verify-full',
        `expected DATABASE_SSL=${mode} to be rejected`,
      );
    });
  }

  setEnv('DATABASE_SSL', 'verify-full');
  setEnv('NEON_EXPECTED_HOST', undefined);
  check('missing NEON_EXPECTED_HOST is rejected', () => {
    expectThrowMessage(
      () => assertNeonTargetUrlIdentity(makeAdminUrl(), makeRuntimeUrl()),
      'NEON_EXPECTED_HOST is required',
      'expected missing NEON_EXPECTED_HOST to be rejected',
    );
  });

  setEnv('DATABASE_SSL', 'verify-full');
  setEnv('NEON_EXPECTED_HOST', 'example.com');
  check('non-Neon host in NEON_EXPECTED_HOST is rejected', () => {
    expectThrowMessage(
      () => assertNeonTargetUrlIdentity(makeAdminUrl(), makeRuntimeUrl()),
      '.neon.tech',
      'expected non-Neon NEON_EXPECTED_HOST to be rejected',
    );
  });

  setEnv('DATABASE_SSL', 'verify-full');
  setEnv('NEON_EXPECTED_HOST', approvedHost);
  check('divergent hostname is rejected', () => {
    const divergent = 'ep-other-host-ab12cd.c-18.us-east-1.aws.neon.tech';
    expectThrowMessage(
      () => assertNeonTargetUrlIdentity(makeAdminUrl({ host: divergent }), makeRuntimeUrl({ host: divergent })),
      'Connection hostname does not match NEON_EXPECTED_HOST',
      'expected divergent hostname to be rejected',
    );
  });

  check('pooler endpoint is rejected', () => {
    const pooler = 'ep-odd-hat-bmsxaab4-pooler.c-18.us-east-1.aws.neon.tech';
    setEnv('NEON_EXPECTED_HOST', pooler);
    expectThrowMessage(
      () => assertNeonTargetUrlIdentity(makeAdminUrl({ host: pooler }), makeRuntimeUrl({ host: pooler })),
      'pooler',
      'expected pooler endpoint to be rejected',
    );
    setEnv('NEON_EXPECTED_HOST', approvedHost);
  });

  check('wrong database is rejected', () => {
    expectThrowMessage(
      () => assertNeonTargetUrlIdentity(makeAdminUrl({ database: 'neondb_copy' }), makeRuntimeUrl()),
      'must target database neondb',
      'expected wrong database to be rejected',
    );
  });

  check('wrong admin user is rejected', () => {
    expectThrowMessage(
      () => assertNeonTargetUrlIdentity(makeAdminUrl({ user: 'jp2_runtime' }), makeRuntimeUrl()),
      'Administrative connection must authenticate as neondb_owner',
      'expected wrong admin user to be rejected',
    );
  });

  check('wrong runtime user is rejected', () => {
    expectThrowMessage(
      () => assertNeonTargetUrlIdentity(makeAdminUrl(), makeRuntimeUrl({ user: 'neondb_owner' })),
      'Runtime connection must authenticate as jp2_runtime',
      'expected wrong runtime user to be rejected',
    );
  });

  check('correct Neon configuration passes the offline validation', () => {
    setEnv('DATABASE_SSL', 'verify-full');
    setEnv('NEON_EXPECTED_HOST', approvedHost);
    assertNeonTargetUrlIdentity(makeAdminUrl(), makeRuntimeUrl());
  });

  // --- Behavioral: the real bootstrap refuses unsafe flags before any connection/migration/seed.
  const unsafeCases = [
    ['HOMOLOGACAO_MODE=false', { HOMOLOGACAO_MODE: 'false' }, 'HOMOLOGACAO_MODE=true is required'],
    ['HOMOLOGACAO_SEED=false', { HOMOLOGACAO_SEED: 'false' }, 'HOMOLOGACAO_SEED=true is required'],
    ['ENABLE_REAL_APPROVALS=true', { ENABLE_REAL_APPROVALS: 'true' }, 'ENABLE_REAL_APPROVALS=false is required'],
    ['SEED_DEV_USERS=true', { SEED_DEV_USERS: 'true' }, 'SEED_DEV_USERS=false is required'],
    ['DATABASE_SSL=require', { DATABASE_SSL: 'require' }, 'DATABASE_SSL must be verify-full'],
  ];
  for (const [label, overrides, expectedMessage] of unsafeCases) {
    await checkAsync(`bootstrap refuses ${label}`, async () => {
      const env = bootstrapEnv(overrides);
      const { code, output } = await runBootstrap(env);
      assertRefusal(code, output, expectedMessage, label);
    });
  }
  // --- Behavioral: the Mission 3 CLIs reject unexpected SEED_DEV_USERS values.
  const strictSeedFlagCases = [
    ['SEED_DEV_USERS=1', { SEED_DEV_USERS: '1' }],
    ['SEED_DEV_USERS=TRUE', { SEED_DEV_USERS: 'TRUE' }],
    ['SEED_DEV_USERS=yes', { SEED_DEV_USERS: 'yes' }],
    ['SEED_DEV_USERS=on', { SEED_DEV_USERS: 'on' }],
  ];
  for (const [label, overrides] of strictSeedFlagCases) {
    await checkAsync(`master-admin CLI refuses ${label} before any connection`, async () => {
      const env = bootstrapEnv({
        SEED_DEV_USERS: overrides.SEED_DEV_USERS,
        HOMOLOGACAO_MASTER_EMAIL: 'contato@masterplayx.com.br',
        HOMOLOGACAO_MASTER_NAME: 'Diretor Master PlayX',
        HOMOLOGACAO_MASTER_PASSWORD: 'offline-fake-master-password-0000000000',
      });
      const { code, output } = await captureChild([path.join(root, 'scripts/render/homologacao-master-admin.mjs')], env);
      assertRefusal(code, output, 'SEED_DEV_USERS', label);
    });
  }
  for (const [label, overrides] of strictSeedFlagCases) {
    await checkAsync(`retire-legacy CLI refuses ${label} before any connection`, async () => {
      const env = bootstrapEnv({
        SEED_DEV_USERS: overrides.SEED_DEV_USERS,
        HOMOLOGACAO_MASTER_EMAIL: 'contato@masterplayx.com.br',
      });
      const { code, output } = await captureChild([path.join(root, 'scripts/render/homologacao-retire-legacy.mjs')], env);
      assertRefusal(code, output, 'SEED_DEV_USERS', label);
    });
  }
  for (const [label, overrides] of strictSeedFlagCases) {
    await checkAsync(`provision CLI rejects ${label} before any connection`, async () => {
      const env = bootstrapEnv({
        SEED_DEV_USERS: overrides.SEED_DEV_USERS,
        HOMOLOGACAO_MASTER_EMAIL: 'contato@masterplayx.com.br',
        HOMOLOGACAO_MASTER_NAME: 'Diretor Master PlayX',
        HOMOLOGACAO_MASTER_PASSWORD: 'offline-fake-master-password-0000000000',
      });
      const { code, output } = await captureChild([path.join(root, 'scripts/render/homologacao-provision.mjs')], env);
      assertRefusal(code, output, 'SEED_DEV_USERS', label);
    });
  }
  for (const [label, overrides] of strictSeedFlagCases) {
    await checkAsync(`migrate CLI rejects ${label} before any connection`, async () => {
      const env = bootstrapEnv({ SEED_DEV_USERS: overrides.SEED_DEV_USERS });
      const { code, output } = await captureChild([path.join(root, 'scripts/render/homologacao-migrate.mjs')], env);
      assertRefusal(code, output, 'SEED_DEV_USERS', label);
    });
  }

  // --- Behavioral: the migrate CLI surfaces a sanitized, categorized preflight diagnostic
  // (Mission 10.1): the failure must name the missing/mismatched condition without
  // ever printing the DATABASE_URL, a password or a token — stderr + the Actions
  // Step Summary ($GITHUB_STEP_SUMMARY).
  const migrateDiagnosticCases = [
    { label: 'DATABASE_URL missing', remove: ['DATABASE_URL'], category: 'secret-missing' },
    { label: 'NEON_EXPECTED_HOST missing', remove: ['NEON_EXPECTED_HOST'], category: 'var-missing' },
    { label: 'pooler host', overrides: { DATABASE_URL: 'postgresql://neondb_owner:' + fakeAdminPassword + '@ep-odd-hat-bmsxaab4-pooler.c-18.us-east-1.aws.neon.tech/neondb?sslmode=verify-full' }, category: 'pooler-host' },
    { label: 'wrong database', overrides: { DATABASE_URL: 'postgresql://neondb_owner:' + fakeAdminPassword + '@' + approvedHost + '/neondb_alt?sslmode=verify-full' }, category: 'database-mismatch' },
    { label: 'wrong user', overrides: { DATABASE_URL: 'postgresql://neondb_evil:' + fakeAdminPassword + '@' + approvedHost + '/neondb?sslmode=verify-full' }, category: 'user-mismatch' },
    { label: 'short runtime password', overrides: { RUNTIME_DATABASE_PASSWORD: 'short' }, category: 'password-length' },
    { label: 'malformed URL', overrides: { DATABASE_URL: 'not-a-url-at-all' }, category: 'url-parse' },
    { label: 'SEED_DEV_USERS=yes', overrides: { SEED_DEV_USERS: 'yes' }, category: 'config-guard' },
  ];
  for (const { label, overrides, remove, category } of migrateDiagnosticCases) {
    await checkAsync(`migrate CLI preflight diagnostic: ${label}`, async () => {
      const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'jp2-preflight-'));
      const summaryPath = path.join(tmpDir, 'summary.md');
      const env = bootstrapEnv(overrides);
      if (remove) { for (const key of remove) delete env[key]; }
      env.GITHUB_STEP_SUMMARY = summaryPath;
      try {
        const { code, output } = await captureChild([path.join(root, 'scripts/render/homologacao-migrate.mjs')], env);
        if (code === 0) throw new Error(`migrate CLI must exit non-zero for ${label}`);
        if (!existsSync(summaryPath)) throw new Error(`migrate CLI must write a Step Summary for ${label}`);
        const summary = readSummaryFile(summaryPath, 'utf8');
        if (!summary.includes(`**Categoria:** ${category}`)) throw new Error(`summary must name the ${category} category (got: ${summary.slice(0, 400)})`);
        if (summary.includes(fakeAdminPassword) || summary.includes(fakeRuntimePassword)) {
          throw new Error(`summary must never contain the admin/runtime password`);
        }
        if (summary.includes('neondb_owner:') || summary.includes('neondb_evil:')) {
          throw new Error(`summary must never contain a connection URL`);
        }
        // stderr must warn the operator without echoing credentials.
        if (output.includes(fakeAdminPassword) || output.includes(fakeRuntimePassword)) {
          throw new Error(`stderr must never contain the admin/runtime password`);
        }
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  }

  await checkAsync('bootstrap refuses missing NEON_EXPECTED_HOST', async () => {
    const env = bootstrapEnv();
    delete env.NEON_EXPECTED_HOST;
    const { code, output } = await runBootstrap(env);
    assertRefusal(code, output, 'NEON_EXPECTED_HOST is required', 'missing NEON_EXPECTED_HOST');
  });

  // --- Structural: validate Neon identity before any lock, migrate, marker or seed.
  // --- Structural: the preflight gates readiness on client-side certificate
  // validation, never on the server-side pg_stat_ssl view (Neon proxy-specific).
  check('preflight gates ready on the client-side approval function, not pg_stat_ssl', () => {
    const source = readFileSync(path.join(root, 'scripts/render/preflight.mjs'), 'utf8');
    if (!source.includes("databaseModule('tls-approval')")) {
      throw new Error('preflight.mjs must load the client-side approval module');
    }
    if (!/const approval = evaluateHomologacaoApproval\(/.test(source)) {
      throw new Error('preflight.mjs must evaluate readiness via evaluateHomologacaoApproval');
    }
    if (/const tlsReady\s*=/.test(source) || /const runtimeTlsReady\s*=/.test(source)) {
      throw new Error('preflight.mjs must not compute tlsReady/runtimeTlsReady inline');
    }
    if (!/ready: approval\.ready/.test(source)) {
      throw new Error('preflight.mjs ready must come from approval.ready');
    }
    if (!/certificateVerified: approval\.certificateVerified/.test(source)) {
      throw new Error('preflight.mjs certificateVerified must come from approval.certificateVerified');
    }
    for (const key of ['tlsActive', 'runtimeTlsActive', 'tlsVersion', 'runtimeTlsVersion']) {
      if (!source.includes(key)) throw new Error(`report must preserve ${key} as a diagnostic`);
    }
    if (!source.includes('tlsDiagnostics')) {
      throw new Error('report must mark tlsActive/runtimeTlsActive/tlsVersion/runtimeTlsVersion as server-side diagnostics only');
    }
    if (/ready: Boolean\([^\)]*tlsActive/s.test(source) || /certificateVerified: sslMode === 'verify-full' &&[^\n]*tlsActive/.test(source)) {
      throw new Error('server-side pg_stat_ssl must not appear in the approval criteria');
    }
    const testSource = readFileSync(path.join(root, 'packages/database/src/tls-approval.ts'), 'utf8');
    if (!testSource.includes('administratorCertificateAuthorized') || !testSource.includes('runtimeCertificateAuthorized')) {
      throw new Error('approval module must require both clients\' certificate verification');
    }
    if (!testSource.includes("sslMode === 'verify-full'")) {
      throw new Error('approval module must require sslmode=verify-full');
    }
  });

  // --- Structural: the runtime-role verify-full gate is client-side, never pg_stat_ssl.
  check('runtime-role.ts does not gate the runtime on pg_stat_ssl', () => {
    const source = readFileSync(path.join(root, 'packages/database/src/runtime-role.ts'), 'utf8');
    if (/pg_stat_ssl\s+WHERE\s+pid/i.test(source)) {
      throw new Error('runtime-role.ts must not use pg_stat_ssl to gate the runtime connection');
    }
    if (!source.includes('isAuthorizedTlsStream')) {
      throw new Error('runtime-role.ts must gate the runtime on the client-side certificate check');
    }
  });

  check('bootstrap validates the Neon target before lock/migrate/seed', () => {
    const source = readFileSync(path.join(root, 'scripts/render/bootstrap.mjs'), 'utf8');
    const neonAt = source.indexOf('assertNeonHomologacaoTarget');
    const lockAt = source.indexOf('SELECT pg_advisory_lock(841917231)');
    const migrateAt = source.indexOf("'migrate', 'deploy'");
    const seedAt = source.indexOf('packages/database/dist/seed.js');
    const homologacaoSeedAt = source.indexOf('packages/database/dist/homologacao-seed.js');
    if (neonAt < 0 || lockAt < 0 || migrateAt < 0 || seedAt < 0 || homologacaoSeedAt < 0) {
      throw new Error('bootstrap.mjs is missing one of the expected Neon/migrate/seed steps');
    }
    if (!(neonAt < lockAt && lockAt < migrateAt && migrateAt < seedAt && seedAt < homologacaoSeedAt)) {
      throw new Error('bootstrap.mjs must validate Neon identity before lock, migration and seeds');
    }
  });

  // --- Structural: the normal API start command never runs bootstrap, the
  // controlled migration or identity provisioning (Mission 3 controlled flow).
  check('normal API start command contains only preflight + start-api (no bootstrap, no migration, no provisioning)', () => {
    const blueprint = readFileSync(path.join(root, 'render.yaml'), 'utf8');
    const yaml = parseYaml(blueprint);
    const api = (yaml.services ?? []).find((service) => service.name === 'jp2-homologacao-api');
    if (!api) throw new Error('render.yaml is missing the API service');
    const start = api.startCommand ?? '';
    if (!start.includes('scripts/render/preflight.mjs')) throw new Error('API start must run preflight first');
    if (!start.includes('scripts/render/start-api.mjs')) throw new Error('API start must run start-api');
    if (start.indexOf('preflight.mjs') > start.indexOf('start-api.mjs')) throw new Error('preflight must run before start-api');
    for (const forbidden of ['bootstrap.mjs', 'homologacao-migrate.mjs', 'homologacao-provision.mjs']) {
      if (start.includes(forbidden)) throw new Error(`API start must not run ${forbidden} (got: ${start})`);
    }
  });

  // --- Structural: no workflow shell script may interpolate any workflow
  // context or input — shell blocks are referenced ONLY via env vars.
  check('workflow shell blocks never interpolate ${{ }} expressions (inputs must flow via env vars)', () => {
    const workflowsDir = path.join(root, '.github', 'workflows');
    const files = readdirSync(workflowsDir).filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'));
    if (files.length === 0) throw new Error('no workflows found');
    for (const file of files) {
      const yaml = parseYaml(readFileSync(path.join(workflowsDir, file), 'utf8'));
      for (const [jobName, job] of Object.entries(yaml.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          if (typeof step.run !== 'string') continue;
          const match = step.run.match(/\$\{\{[^}]*\}\}/);
          if (match) {
            throw new Error(
              `${file}: step "${step.name}" (job ${jobName}) interpolates "${match[0]}" into the shell script — pass values through env vars and use quoted expansions instead`,
            );
          }
        }
      }
    }
  });

  // --- Structural: the controlled operational workflow (migration + provisioning).
  check('controlled operational workflow: workflow_dispatch + protected environment + gated steps', () => {
    const workflowPath = path.join(root, '.github', 'workflows', 'homologacao-controlled-flow.yml');
    const yaml = parseYaml(readFileSync(workflowPath, 'utf8'));

    // Manual only: workflow_dispatch is the only trigger.
    const on = yaml.on ?? yaml.true;
    const triggers = on && typeof on === 'object' && !Array.isArray(on) ? Object.keys(on) : [];
    if (triggers.length !== 1 || triggers[0] !== 'workflow_dispatch') {
      throw new Error(`workflow must be workflow_dispatch ONLY (got triggers: ${triggers.join(', ')})`);
    }
    const dispatch = on.workflow_dispatch ?? {};
    if (!dispatch || dispatch.inputs?.reason?.required !== true) {
      throw new Error('workflow_dispatch must require an explicit reason (audit trail)');
    }

    // The run_provisioning input: boolean, required, default false — and no
    // credential-like default/description anywhere in the inputs block.
    const provisioningInput = dispatch.inputs?.run_provisioning;
    if (!provisioningInput) throw new Error('workflow_dispatch must declare the boolean run_provisioning input (provisioning is denied by default)');
    if (provisioningInput.type !== 'boolean') throw new Error(`run_provisioning must be type: boolean (got: ${provisioningInput.type})`);
    if (provisioningInput.required !== true) throw new Error(`run_provisioning must be required: true (got: ${JSON.stringify(provisioningInput.required)})`);
    if (provisioningInput.default !== false) throw new Error(`run_provisioning must default to false (got: ${JSON.stringify(provisioningInput.default)})`);
    if (typeof provisioningInput.description !== 'string' || !/provisionamento|provision/i.test(provisioningInput.description)) {
      throw new Error('run_provisioning must carry a clear description (provisionamento MASTER_ADMIN)');
    }
    const inputsPayload = JSON.stringify(dispatch.inputs ?? {});
    for (const pattern of ['PASSWORD', 'SECRET', 'TOKEN', 'PRIVATE', 'KEY', 'DATABASE_URL']) {
      if (inputsPayload.toUpperCase().includes(pattern)) throw new Error(`inputs block must not embed secrets (found ${pattern})`);
    }

    // Both etapas must run in the protected environment.
    const jobs = yaml.jobs ?? {};
    const names = Object.keys(jobs);
    if (names.length !== 2) throw new Error(`workflow must have exactly Etapa A and Etapa B jobs (got: ${names.join(', ')})`);
    const [etapaAName, etapaBName] = names;
    const etapaA = jobs[etapaAName];
    const etapaB = jobs[etapaBName];
    if (etapaA.environment !== 'homologacao-mission3') throw new Error('Etapa A must declare the protected homologacao-mission3 environment');
    if (etapaB.environment !== 'homologacao-mission3') throw new Error('Etapa B must declare the protected homologacao-mission3 environment');

    // Etapa B depends on Etapa A success AND on the explicit boolean authorization —
    // a migration failure blocks provisioning, and the default (false) blocks it too.
    if (etapaB.needs !== etapaAName) throw new Error(`Etapa B must require "${etapaAName}" (got: ${etapaB.needs})`);
    const provisioningCondition = String(etapaB.if ?? '');
    if (!/needs\.etapa-a-migracao\.result\s*==\s*'success'/.test(provisioningCondition)) {
      throw new Error(`Etapa B must require Etapa A success (needs.etapa-a-migracao.result == 'success'); got: ${provisioningCondition}`);
    }
    if (!/inputs\.run_provisioning\s*==\s*true/.test(provisioningCondition)) {
      throw new Error(`Etapa B must require the explicit run_provisioning=true authorization; got: ${provisioningCondition}`);
    }
    if (/\|\||\bOR\b/.test(provisioningCondition)) {
      throw new Error(`Etapa B condition must be a strict AND of both gates (no fallback that provisions without explicit authorization); got: ${provisioningCondition}`);
    }
    if (/\b(always|failure|cancelled)\s*\(/.test(provisioningCondition)) {
      throw new Error(`Etapa B condition must not use always()/failure()/cancelled() — these would provision regardless of the gates; got: ${provisioningCondition}`);
    }
    // Any occurrence of the success() status function is rejected — including
    // inside a compound expression. The literal comparison with the string
    // 'success' (needs.etapa-a-migracao.result == 'success') must still pass.
    if (/\bsuccess\s*\(\s*\)/.test(provisioningCondition)) {
      throw new Error(`Etapa B must not use the success() status function anywhere in the condition (use the explicit needs.etapa-a-migracao.result == 'success' comparison); got: ${provisioningCondition}`);
    }

    // No step/job carries continue-on-error; Etapa B is the terminal stage.
    for (const [jobName, job] of Object.entries(jobs)) {
      if (job['continue-on-error'] === true || job.continueOnError === true) throw new Error(`${jobName} must not carry continue-on-error`);
      for (const step of job.steps ?? []) {
        if (step['continue-on-error'] === true || step.continueOnError === true) throw new Error(`${jobName}: a step must not carry continue-on-error`);
      }
    }
    const lastStepB = etapaB.steps?.[etapaB.steps.length - 1];
    if (typeof lastStepB?.run !== 'string' || !lastStepB.run.includes('homologacao-provision.mjs')) {
      throw new Error('the terminal step must be the provisioning CLI (Etapa B)');
    }

    // Install/compile steps carry NO secrets: only the CLI run steps may.
    for (const [jobName, job] of Object.entries(jobs)) {
      for (const step of job.steps ?? []) {
        const env = step.env ?? {};
        const stepIsCli = typeof step.run === 'string' && /homologacao-(migrate|provision)\.mjs/.test(step.run);
        if (!stepIsCli && (Object.keys(env).some((key) => /PASSWORD|SECRET|KEY|EMAIL|NAME|TOKEN|PRIVATE/u.test(key)) || /\$\{\{\s*(secrets|vars)\./.test(JSON.stringify(env)))) {
          throw new Error(`${jobName}: build/install step "${step.name}" must not carry secrets`);
        }
        if (stepIsCli && Object.keys(env).filter((key) => /PASSWORD|SECRET|KEY/u.test(key)).length === 0) {
          // Every CLI run step carries at least one secret.
          throw new Error(`${jobName}: CLI step "${step.name}" must not run without secrets`);
        }
      }
    }

    // The reason is echoed via env binding, never interpolated into the shell.
    for (const [jobName, cliKey] of [[etapaAName, 'homologacao-migrate.mjs'], [etapaBName, 'homologacao-provision.mjs']]) {
      const cli = (jobs[jobName].steps ?? []).find((step) => typeof step.run === 'string' && step.run.includes(cliKey));
      const cliEnv = cli?.env ?? {};
      if (cliEnv.AUDIT_REASON !== '${{ inputs.reason }}') throw new Error(`${jobName}: CLI step must bind the reason through env.AUDIT_REASON`);
      if (!cli || !/AUDIT_REASON/.test(cli.run) || !/printf/.test(cli.run) || !/\"\$AUDIT_REASON\"/.test(cli.run)) throw new Error(`${jobName}: CLI step must echo the reason with a quoted AUDIT_REASON printf`);
    }

    // Etapa A: only the migration CLI, with the Neon/migration contract env — not the master identity or AUTH_ENCRYPTION_KEY.
    const cliA = (etapaA.steps ?? []).find((step) => typeof step.run === 'string' && step.run.includes('homologacao-migrate.mjs'));
    if (!cliA) throw new Error('Etapa A must run homologacao-migrate.mjs');
    const envA = cliA.env ?? {};
    for (const key of ['DATABASE_URL', 'RUNTIME_DATABASE_PASSWORD', 'NEON_EXPECTED_HOST', 'DATABASE_SSL', 'HOMOLOGACAO_MODE', 'ENABLE_REAL_APPROVALS', 'SEED_DEV_USERS', 'NODE_ENV']) {
      if (!(key in envA)) throw new Error(`Etapa A must require ${key}`);
    }
    for (const key of ['AUTH_ENCRYPTION_KEY', 'HOMOLOGACAO_MASTER_EMAIL', 'HOMOLOGACAO_MASTER_NAME', 'HOMOLOGACAO_MASTER_PASSWORD']) {
      if (key in envA) throw new Error(`Etapa A must not require ${key} (identity provisioning data belongs to Etapa B)`);
    }
    if (envA.DATABASE_SSL !== 'verify-full') throw new Error('Etapa A must require DATABASE_SSL=verify-full');
    if (envA.NODE_ENV !== 'production') throw new Error('Etapa A must require NODE_ENV=production');
    if (envA.HOMOLOGACAO_MODE !== 'true') throw new Error('Etapa A must require HOMOLOGACAO_MODE=true');

    // Etapa B: only the provisioning CLI, carrying the full controlled contract (master identity + hosting + secrets).
    const cliB = (etapaB.steps ?? []).find((step) => typeof step.run === 'string' && step.run.includes('homologacao-provision.mjs'));
    if (!cliB) throw new Error('Etapa B must run homologacao-provision.mjs');
    const envB = cliB.env ?? {};
    for (const key of ['DATABASE_URL', 'RUNTIME_DATABASE_PASSWORD', 'NEON_EXPECTED_HOST', 'DATABASE_SSL', 'HOMOLOGACAO_MODE', 'ENABLE_REAL_APPROVALS', 'SEED_DEV_USERS', 'NODE_ENV', 'AUTH_ENCRYPTION_KEY', 'HOMOLOGACAO_MASTER_EMAIL', 'HOMOLOGACAO_MASTER_NAME', 'HOMOLOGACAO_MASTER_PASSWORD']) {
      if (!(key in envB)) throw new Error(`Etapa B must require ${key}`);
    }
    if (envB.NODE_ENV !== 'production') throw new Error('Etapa B must require NODE_ENV=production');
    if (envB.DATABASE_SSL !== 'verify-full') throw new Error('Etapa B must require DATABASE_SSL=verify-full');
    if (envB.HOMOLOGACAO_MASTER_PASSWORD !== '${{ secrets.HOMOLOGACAO_MASTER_PASSWORD }}') throw new Error('master password must come from the protected environment, never inline');
  });

  // --- Structural: the combined master-admin operation CLI (Mission 3 definitiva).
  check('master-admin CLI exists, defaults to dry-run, and is not auto-wired', () => {
    const cliPath = path.join(root, 'scripts/render/homologacao-master-admin.mjs');
    if (!existsSync(cliPath)) throw new Error('scripts/render/homologacao-master-admin.mjs is missing');
    const source = readFileSync(cliPath, 'utf8');

    // Dry-run by default, explicit --confirm to apply.
    if (!source.includes('--confirm')) throw new Error('master-admin CLI must require --confirm to apply the combined operation');
    if (!source.includes('dryRun')) throw new Error('master-admin CLI must default to dry-run');
    if (!source.includes('runMasterAdminOperation')) throw new Error('master-admin CLI must delegate to the dedicated combined library');

    // Never rewires the normal provisioning or the normal startup.
    if (/homologacao-provision\.mjs|bootstrap\.mjs|homologacao-migrate\.mjs|homologacao-retire-legacy\.mjs/.test(source)) {
      throw new Error('master-admin CLI must not invoke another operational command');
    }
    for (const forbidden of ['bootstrap.mjs', 'homologacao-migrate.mjs', 'homologacao-provision.mjs', 'homologacao-retire-legacy.mjs', 'homologacao-master-admin.mjs']) {
      const blueprint = readFileSync(path.join(root, 'render.yaml'), 'utf8');
      if (blueprint.includes(forbidden)) throw new Error(`render.yaml must not wire ${forbidden} into startup`);
    }
    const workflow = readFileSync(path.join(root, '.github', 'workflows', 'homologacao-controlled-flow.yml'), 'utf8');
    if (workflow.includes('homologacao-master-admin.mjs')) throw new Error('the master-admin CLI must not be wired into the controlled workflow (manual Director step)');

    // The CLI never bypasses validation: it requires the official director
    // identity (env only) and never lets it be the legacy placeholder.
    if (!/masterEmail|HOMOLOGACAO_MASTER_EMAIL/.test(source)) throw new Error('master-admin CLI must require the official director identity');

    // Secrets are redacted from any error output — no secret can leak to logs.
    if (!/redact/.test(source) || !/import/.test(source)) throw new Error('master-admin CLI must redact errors via the shared redaction helper');
  });

  // --- Structural: the provisioning gate (Mission 10.1) — run_provisioning default
  // false ⇒ provisioning skipped; run_provisioning=true does NOT bypass Etapa A failure.
  check('controlled workflow: Etapa B stays skipped by default and cannot bypass Etapa A failure', () => {
    const workflowPath = path.join(root, '.github', 'workflows', 'homologacao-controlled-flow.yml');
    const yaml = parseYaml(readFileSync(workflowPath, 'utf8'));
    const inputs = yaml.on?.workflow_dispatch?.inputs ?? {};
    const jobB = yaml.jobs?.['etapa-b-provisionamento'];
    const condition = String(jobB?.if ?? '');
    const inputType = inputs?.run_provisioning?.type;
    const inputDefault = inputs?.run_provisioning?.default;
    const inputRequired = inputs?.run_provisioning?.required;

    if (inputType !== 'boolean') throw new Error('run_provisioning must be a boolean input');
    if (inputRequired !== true) throw new Error('run_provisioning must be required: true');
    if (inputDefault !== false) throw new Error('run_provisioning default must be false (boolean)');
    if (!condition.includes("needs.etapa-a-migracao.result == 'success'")) {
      throw new Error('Etapa B must require Etapa A success (is: success must gate provisioning)');
    }
    if (!condition.includes('inputs.run_provisioning == true')) {
      throw new Error('Etapa B must require the explicit run_provisioning == true authorization');
    }
    // The default-false guarantee: with the default, inputs.run_provisioning is false,
    // so the ANDed condition is false ⇒ the job is skipped (provisioning never runs).
    // The true path: with run_provisioning=true, the condition is true ONLY when the
    // migration also succeeded — a failing Etapa A ⇒ the job is skipped (needs.result !== 'success').
    console.log('    → Etapa B default: runs only when Etapa A succeeds AND inputs.run_provisioning == true (default false); provisioning is skipped by default and never bypasses Etapa A failure.');
  });

  // --- Structural: the combined master-admin workflow (Mission 3 definitiva).
  check('master-admin workflow: manual-only trigger, protected env, exclusive modes, no auto-chain, no secrets in logs', () => {
    const workflowPath = path.join(root, '.github', 'workflows', 'homologacao-master-admin.yml');
    if (!existsSync(workflowPath)) throw new Error('master-admin workflow is missing');

    // The superseded independent retirement workflow must not linger: one
    // workflow handles the whole recovery — retirement + provisioning.
    const retired = path.join(root, '.github', 'workflows', 'homologacao-retire-legacy.yml');
    if (existsSync(retired)) throw new Error('the superseded retirement workflow must be gone — the master-admin workflow covers retirement + provisioning');

    const yaml = parseYaml(readFileSync(workflowPath, 'utf8'));

    // 1. workflow_dispatch ONLY — never automatic in push/PR/schedule.
    const on = yaml.on ?? yaml.true;
    const triggers = on && typeof on === 'object' && !Array.isArray(on) ? Object.keys(on) : [];
    if (triggers.length !== 1 || triggers[0] !== 'workflow_dispatch') {
      throw new Error(`master-admin workflow must be workflow_dispatch ONLY (got triggers: ${triggers.join(', ')})`);
    }

    // 2. Inputs: mode (choice obrigatório) + reason (string obrigatório) — nothing else.
    const dispatch = on.workflow_dispatch ?? {};
    const inputs = dispatch.inputs ?? {};
    if (Object.keys(inputs).sort().join(',') !== 'mode,reason') {
      throw new Error(`master-admin workflow must expose exactly mode and reason inputs (got: ${Object.keys(inputs).join(', ')})`);
    }
    const mode = inputs.mode;
    const reason = inputs.reason;
    if (!mode || mode.type !== 'choice' || mode.required !== true) throw new Error('mode input must be a required choice');
    if (!Array.isArray(mode.options) || mode.options.length !== 2
      || !mode.options.includes('dry-run') || !mode.options.includes('confirm')) {
      throw new Error('mode options must be exactly dry-run and confirm');
    }
    if (!reason || reason.type !== 'string' || reason.required !== true) throw new Error('reason input must be a required string');

    // 3. Exactly two exclusive jobs in the protected environment, no auto-chain.
    const jobs = yaml.jobs ?? {};
    const names = Object.keys(jobs);
    if (names.length !== 2) throw new Error(`master-admin workflow must have exactly two jobs (got: ${names.join(', ')})`);
    for (const [jobName, job] of Object.entries(jobs)) {
      if (job.environment !== 'homologacao-mission3') throw new Error(`${jobName} must declare the protected homologacao-mission3 environment`);
      if (job.needs !== undefined) throw new Error(`${jobName} must not have needs (the dry-run never auto-triggers the confirm)`);
      if (job['continue-on-error'] === true || job.continueOnError === true) throw new Error(`${jobName} must not carry continue-on-error`);
      if (job['continue-on-failure'] === true || job.continueOnFailure === true) throw new Error(`${jobName} must not carry continue-on-failure`);
      for (const step of job.steps ?? []) {
        if (step['continue-on-error'] === true || step.continueOnError === true) throw new Error(`${jobName}: a step must not carry continue-on-error`);
        if (step['continue-on-failure'] === true || step.continueOnFailure === true) throw new Error(`${jobName}: a step must not carry continue-on-failure`);
      }
    }
    const dryRun = jobs['simulacao-dry-run'];
    const confirm = jobs['operacao-confirm'];
    if (!dryRun || !confirm) throw new Error('must have simulacao-dry-run and operacao-confirm jobs');
    if (dryRun.if !== "${{ inputs.mode == 'dry-run' }}") throw new Error('dry-run job must be gated on mode == dry-run');
    if (confirm.if !== "${{ inputs.mode == 'confirm' }}") throw new Error('confirm job must be gated on mode == confirm');

    // 4. Secrets: none in build/install steps; CLI steps carry the reused values only.
    const requiredCliKeys = ['DATABASE_URL', 'RUNTIME_DATABASE_PASSWORD', 'NEON_EXPECTED_HOST', 'HOMOLOGACAO_MASTER_EMAIL', 'HOMOLOGACAO_MASTER_NAME', 'HOMOLOGACAO_MASTER_PASSWORD', 'DATABASE_SSL', 'HOMOLOGACAO_MODE', 'ENABLE_REAL_APPROVALS', 'SEED_DEV_USERS', 'NODE_ENV'];
    const forbiddenCliKeys = ['AUTH_ENCRYPTION_KEY', 'HOMOLOGACAO_TOTP_SECRET'];
    for (const [jobName, job] of Object.entries(jobs)) {
      for (const step of job.steps ?? []) {
        const env = step.env ?? {};
        const stepIsCli = typeof step.run === 'string' && step.run.includes('homologacao-master-admin.mjs');
        // Build/install steps carry NO secrets — only the CLI step carries segredos.
        if (!stepIsCli && (Object.keys(env).some((key) => /PASSWORD|SECRET|KEY|EMAIL|NAME|TOKEN|PRIVATE/u.test(key)) || /\$\{\{\s*(secrets|vars)\./.test(JSON.stringify(env)))) {
          throw new Error(`${jobName}: build/install step "${step.name}" must not carry secrets (got keys: ${Object.keys(env).join(', ')})`);
        }
        if (stepIsCli) {
          if (typeof step.run !== 'string') throw new Error(`${jobName}: CLI step must have a run command`);
          for (const key of Object.keys(env)) {
            if (forbiddenCliKeys.some((forbidden) => key.toUpperCase() === forbidden)) throw new Error(`${jobName}: CLI step must not require ${key}`);
          }
          for (const key of requiredCliKeys) {
            if (!(key in env)) throw new Error(`${jobName}: CLI step must require ${key}`);
          }
          if (env.DATABASE_SSL !== 'verify-full') throw new Error(`${jobName}: CLI step must require DATABASE_SSL=verify-full`);
          if (env.HOMOLOGACAO_MODE !== 'true') throw new Error(`${jobName}: CLI step must require HOMOLOGACAO_MODE=true`);
          if (env.ENABLE_REAL_APPROVALS !== 'false') throw new Error(`${jobName}: CLI step must require ENABLE_REAL_APPROVALS=false`);
          if (env.SEED_DEV_USERS !== 'false') throw new Error(`${jobName}: CLI step must require SEED_DEV_USERS=false`);
          if (env.NODE_ENV !== 'production') throw new Error(`${jobName}: CLI step must require NODE_ENV=production`);
          if (env.HOMOLOGACAO_MASTER_PASSWORD !== '${{ secrets.HOMOLOGACAO_MASTER_PASSWORD }}') throw new Error(`${jobName}: master password must come from the protected environment, never inline`);
          // The reason is echoed exactly once, via the AUDIT_REASON env var — never interpolated into the shell.
          if (env.AUDIT_REASON !== '${{ inputs.reason }}') throw new Error(`${jobName}: CLI step must bind the reason through env.AUDIT_REASON`);
          if (!/AUDIT_REASON/.test(step.run) || !/printf/.test(step.run) || !/\"\$AUDIT_REASON\"/.test(step.run)) throw new Error(`${jobName}: CLI step must echo the reason with a quoted AUDIT_REASON printf`);
          if (jobName === 'simulacao-dry-run') {
            if (step.run.includes('--confirm')) throw new Error('dry-run CLI must NOT pass --confirm');
          } else {
            if (!step.run.includes('--confirm')) throw new Error('confirm CLI must pass --confirm to apply the combined operation');
          }
        }
      }
    }

    // 5. No hardcoded secrets anywhere in the workflow.
    for (const raw of yaml.jobs ? Object.values(yaml.jobs).flatMap((j) => j.steps ?? []) : []) {
      for (const value of Object.values(raw.env ?? {})) {
        if (typeof value === 'string' && value.length > 0 && !value.startsWith('${{') && /PASSWORD|SECRET|TOKEN|PRIVATE|KEY/u.test(value)) {
          throw new Error(`hardcoded secret-like value in CLI step (${value.slice(0, 20)}...)`);
        }
      }
    }

    // 6. The main workflow remains unchanged: exactly its two jobs (Etapa A/B), no master-admin or retirement references.
    const principal = readFileSync(path.join(root, '.github', 'workflows', 'homologacao-controlled-flow.yml'), 'utf8');
    if (principal.includes('homologacao-master-admin') || principal.includes('retire-legacy') || principal.includes('retirada-')) {
      throw new Error('the main workflow must not reference the combined master-admin workflow or retirement jobs');
    }
    const principalJobs = (parseYaml(principal).jobs ?? {});
    if (Object.keys(principalJobs).length !== 2) throw new Error('the main workflow must keep exactly Etapa A and Etapa B jobs');
    if (principalJobs['etapa-a-migracao'] === undefined || principalJobs['etapa-b-provisionamento'] === undefined) {
      throw new Error('the main workflow must keep the Etapa A/B job names untouched');
    }
  });

  console.log('');
  if (failures.length > 0) {
    console.error(`Offline harness FAILED: ${failures.length} check(s) failed.`);
    failures.forEach((failure) => console.error(`  - ${failure}`));
    process.exitCode = 1;
    return;
  }
  console.log('Offline Neon contract tests passed: no network access was performed; URL/identity/TLS/flag/refusal contracts hold.');
  console.log('Certificate and connectivity validation against the real Neon endpoint remain pending: it requires a later, unauthorized remote step.');
}

main().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
