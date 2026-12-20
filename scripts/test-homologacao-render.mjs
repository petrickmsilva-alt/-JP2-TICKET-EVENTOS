import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { databaseRequire, redact, root, run } from './render/shared.mjs';
import { expectStatus, SmokeClient } from './render/smoke-client.mjs';

const { default: EmbeddedPostgres } = databaseRequire('embedded-postgres');
const { Client } = databaseRequire('pg');
const children = [];
let currentEnv = process.env;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a test port');
  const { port } = address;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function launch(args, env) {
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const record = { child, log: '', env };
  const capture = (chunk) => {
    record.log = `${record.log}${chunk}`.slice(-20_000);
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  children.push(record);
  return record;
}

async function stop(record) {
  const { child } = record;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 5_000);
  await exited;
  clearTimeout(timer);
}

async function waitFor(record, url, expected = 200) {
  const deadline = Date.now() + 90_000;
  let lastError = 'not attempted';
  while (Date.now() < deadline) {
    if (record.child.exitCode !== null || record.child.signalCode !== null) {
      throw new Error(`Process exited before readiness: ${redact(record.log, record.env)}`);
    }
    try {
      const response = await fetch(url);
      if (response.status === expected) {
        await response.arrayBuffer();
        return;
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(250);
  }
  throw new Error(`Readiness timeout for ${url}: ${lastError}\n${redact(record.log, record.env)}`);
}

async function expectBootstrapRefusal(env, expectedDetail) {
  let output = '';
  try {
    await run(process.execPath, [path.join(root, 'scripts/render/bootstrap.mjs')], {
      env, silent: true,
    });
  } catch (error) {
    output = `${error.stdout ?? ''}${error.stderr ?? ''}`;
  }
  const safeOutput = redact(output, env);
  if (!safeOutput.includes('Homologação bootstrap requires a new, dedicated database')
    || !safeOutput.includes(expectedDetail)) {
    throw new Error(`Homologação bootstrap did not refuse the expected condition (${expectedDetail}): ${safeOutput.slice(-2_000)}`);
  }
}

async function main() {
  const [databasePort, apiPort, webPort] = await Promise.all([availablePort(), availablePort(), availablePort()]);
  const databaseDir = path.join(root, '.data', `render-homologacao-${process.pid}-${randomUUID()}`);
  const storageDir = path.join(root, '.data', `render-homologacao-storage-${process.pid}-${randomUUID()}`);
  const adminPassword = 'render_admin_test_2026';
  const runtimePassword = 'render_runtime_test_2026!';
  const homologacaoPassword = 'Render-Homologacao-Test-2026!';
  const rotatedPassword = 'Render-Homologacao-Rotated-2027!';
  const tlsQuery = '?sslmode=require&uselibpqcompat=true';
  const adminUrl = `postgresql://render_admin:${adminPassword}@127.0.0.1:${databasePort}/postgres${tlsQuery}`;
  const rootUrl = `postgresql://postgres:jp2_embedded_test@127.0.0.1:${databasePort}/postgres${tlsQuery}`;
  const apiOrigin = `http://127.0.0.1:${apiPort}`;
  const webOrigin = `http://127.0.0.1:${webPort}`;
  const certificatePath = path.join(databaseDir, 'homologacao-cert.pem');
  const keyPath = path.join(databaseDir, 'homologacao-key.pem');
  const hbaPath = path.join(databaseDir, 'homologacao-pg_hba.conf');
  const pg = new EmbeddedPostgres({
    databaseDir, user: 'postgres', password: 'jp2_embedded_test', port: databasePort,
    persistent: false, autoRehydrateSymlinks: true, onLog: () => {}, onError: () => {},
    postgresFlags: [
      '-c', 'ssl=on', '-c', `ssl_cert_file=${certificatePath}`, '-c', `ssl_key_file=${keyPath}`,
      '-c', `hba_file=${hbaPath}`,
    ],
  });
  let rootClient;
  try {
    await pg.initialise();
    await run('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-keyout', keyPath, '-out', certificatePath,
    ], { quiet: true });
    await chmod(keyPath, 0o600);
    await writeFile(hbaPath, [
      'local all all trust',
      'hostssl all all 127.0.0.1/32 scram-sha-256',
      'hostssl all all ::1/128 scram-sha-256',
      '',
    ].join('\n'), { mode: 0o600 });
    await pg.start();

    rootClient = new Client({ connectionString: rootUrl });
    await rootClient.connect();
    const rootTls = await rootClient.query('SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
    if (rootTls.rows[0]?.ssl !== true) throw new Error('Test administrator connection is not using TLS');
    await rootClient.query(`CREATE ROLE render_admin WITH LOGIN PASSWORD '${adminPassword}'
      NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS INHERIT`);
    await rootClient.query(`CREATE ROLE jp2_runtime WITH LOGIN PASSWORD '${runtimePassword}'
      NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS`);
    await rootClient.query(`CREATE ROLE jp2_commerce_definer
      NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB INHERIT NOBYPASSRLS`);
    await rootClient.query('GRANT jp2_runtime TO jp2_commerce_definer');
    await rootClient.query('GRANT jp2_commerce_definer TO render_admin');
    await rootClient.query('ALTER DATABASE postgres OWNER TO render_admin');
    await rootClient.query('GRANT CREATE ON SCHEMA public TO render_admin');

    // The hostssl-only pg_hba proves that require never falls back to plaintext.
    const plaintextUrl = new URL(rootUrl);
    plaintextUrl.searchParams.set('sslmode', 'disable');
    plaintextUrl.searchParams.delete('uselibpqcompat');
    const plaintext = new Client({ connectionString: plaintextUrl.toString() });
    let plaintextRejected = false;
    try {
      await plaintext.connect();
    } catch {
      plaintextRejected = true;
    } finally {
      await plaintext.end().catch(() => {});
    }
    if (!plaintextRejected) throw new Error('PostgreSQL accepted a plaintext connection in the TLS-only harness');

    const verifyingUrl = new URL(rootUrl);
    verifyingUrl.searchParams.set('sslmode', 'verify-full');
    verifyingUrl.searchParams.delete('uselibpqcompat');
    const verifying = new Client({ connectionString: verifyingUrl.toString() });
    let certificateRejected = false;
    try {
      await verifying.connect();
    } catch {
      certificateRejected = true;
    } finally {
      await verifying.end().catch(() => {});
    }
    if (!certificateRejected) throw new Error('verify-full accepted the harness self-signed certificate');

    const env = {
      ...process.env,
      NODE_ENV: 'production',
      DATABASE_URL: adminUrl,
      RUNTIME_DATABASE_PASSWORD: runtimePassword,
      AUTH_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATABASE_SSL: 'require',
      HOMOLOGACAO_MODE: 'true',
      HOMOLOGACAO_SEED: 'true',
      HOMOLOGACAO_MASTER_PASSWORD: homologacaoPassword,
      SEED_DEV_USERS: 'false',
      ENABLE_REAL_APPROVALS: 'false',
      PAYMENT_RECONCILIATION_INTERVAL_MS: '0',
      PRISMA_OFFLINE_STRICT: '1',
      NPM_CONFIG_PRODUCTION: 'false',
      NEXT_TELEMETRY_DISABLED: '1',
      TURBO_TELEMETRY_DISABLED: '1',
      TRUST_PROXY: 'false',
      STORAGE_LOCAL_DIR: storageDir,
      APP_ORIGINS: webOrigin,
      WEB_ORIGIN: webOrigin,
      PORT: String(apiPort),
    };
    delete env.RENDER;
    delete env.API_PORT;
    delete env.RUNTIME_DATABASE_URL;
    delete env.API_PROXY_URL;
    delete env.API_INTERNAL_URL;
    currentEnv = env;

    // Standalone preflight runs before any build and needs no dist artifact.
    await run(process.execPath, [path.join(root, 'scripts/render/preflight.mjs')], { env });
    await run('corepack', ['pnpm', '--filter', '@jp2/api...', 'run', 'build'], { env });
    await run('corepack', ['pnpm', '--filter', '@jp2/web...', 'run', 'build'], {
      env: {...env, API_PROXY_URL: apiOrigin, NEXT_PUBLIC_HOMOLOGACAO_MODE: 'true', PORT: String(webPort)},
    });
    // Homologação dedication is checked before migrations/base seed, not only after them.
    // Use separate synthetic databases so the main homologação remains pristine.
    for (const scenario of ['shared', 'partial', 'routine', 'type']) {
      const suffix = `${process.pid}_${scenario}`.replace(/[^a-zA-Z0-9_]/g, '_');
      const database = `jp2_homologacao_${suffix}`;
      await rootClient.query(`CREATE DATABASE "${database}" OWNER render_admin`);
      const scenarioUrl = new URL(adminUrl);
      scenarioUrl.pathname = `/${database}`;
      const scenarioEnv = {...env, DATABASE_URL: scenarioUrl.toString()};
      const setup = new Client({ connectionString: rootUrl.replace('/postgres?', `/${database}?`) });
      await setup.connect();
      try {
        if (scenario === 'shared') {
          await setup.query('CREATE TABLE public.unrelated_shared_data (id integer PRIMARY KEY)');
          await setup.query('INSERT INTO public.unrelated_shared_data VALUES (1)');
        } else if (scenario === 'partial') {
          await setup.query('CREATE TABLE public.users (id uuid PRIMARY KEY)');
        } else if (scenario === 'routine') {
          await setup.query(`CREATE FUNCTION public.jp2_current_user_id(integer) RETURNS uuid
            LANGUAGE sql AS 'SELECT NULL::uuid'`);
        } else {
          await setup.query("CREATE TYPE public.unrelated_type AS ENUM ('fictitious')");
        }
      } finally {
        await setup.end();
      }
      let refusal = '';
      try {
        await run(process.execPath, [path.join(root, 'scripts/render/bootstrap.mjs')], {
          env: scenarioEnv, silent: true,
        });
      } catch (error) {
        refusal = `${error.stdout ?? ''}${error.stderr ?? ''}`;
      }
      if (!refusal.includes('Homologação bootstrap requires a new, dedicated database')) {
        throw new Error(`Homologação ${scenario} database was not rejected before migration: ${refusal.slice(-2_000)}`);
      }
      const verify = new Client({ connectionString: rootUrl.replace('/postgres?', `/${database}?`) });
      await verify.connect();
      try {
        const migrations = await verify.query(
          "SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '_prisma_migrations'",
        );
        if (migrations.rows[0].count !== 0) throw new Error(`Homologação ${scenario} refusal ran migrations`);
        if (scenario === 'shared') {
          const marker = await verify.query('SELECT count(*)::int AS count FROM public.unrelated_shared_data');
          if (marker.rows[0].count !== 1) throw new Error('Shared database marker was changed');
        }
      } finally {
        await verify.end();
      }
      await rootClient.query(`DROP DATABASE "${database}"`);
    }

    await run(process.execPath, [path.join(root, 'scripts/render/bootstrap.mjs')], { env });
    const marker = await rootClient.query(`SELECT
      count(*)::int AS count,
      bool_and(key_fingerprint ~ '^[0-9a-f]{64}$') AS valid_fingerprint
      FROM public.homologacao_runtime_state`);
    const markerPrivilege = await rootClient.query(
      "SELECT has_table_privilege('jp2_runtime', 'public.homologacao_runtime_state', 'SELECT') AS allowed",
    );
    if (marker.rows[0].count !== 1 || !marker.rows[0].valid_fingerprint || markerPrivilege.rows[0].allowed) {
      throw new Error('Homologação marker is missing, malformed or readable by the runtime role');
    }

    const api = launch([path.join(root, 'scripts/render/start-api.mjs')], env);
    await waitFor(api, `${apiOrigin}/api/v1/health`);
    const web = launch([path.join(root, 'scripts/render/start-web.mjs')], {
      ...env,
      API_PROXY_URL: apiOrigin,
      NEXT_PUBLIC_HOMOLOGACAO_MODE: 'true',
      PORT: String(webPort),
    });
    await waitFor(web, webOrigin);

    const anonymous = new SmokeClient(webOrigin, webOrigin);
    const health = expectStatus(await anonymous.request('GET', '/api/v1/health'), 200);
    if (!health.homologacaoMode || health.database !== 'up') throw new Error('Unexpected homologação health response');
    const page = await anonymous.request('GET', '/');
    expectStatus(page, 200);
    if (typeof page.body !== 'string' || !page.body.includes('JP2')) throw new Error('Web HTML was not proxied correctly');
    expectStatus(await anonymous.request('GET', '/api/v1/public/events/festival-masterplay-2027'), 401, 'SESSION_REQUIRED');
    expectStatus(await anonymous.mutation('POST', '/api/v1/auth/login', {
      email: 'operator@masterplay.local', password: homologacaoPassword,
    }), 401, 'INVALID_CREDENTIALS');

    const client = new SmokeClient(webOrigin, webOrigin);
    const login = expectStatus(await client.mutation('POST', '/api/v1/auth/login', {
      email: 'master@masterplay.local', password: homologacaoPassword,
    }), 200);
    if (!login.mfaRequired || !login.mfaEnrollmentRequired) throw new Error('Homologação master did not require initial MFA enrollment');
    const cookie = client.lastSetCookie.find((value) => value.startsWith('jp2_session='));
    if (!cookie || !/Secure/i.test(cookie) || !/HttpOnly/i.test(cookie) || !/SameSite=Strict/i.test(cookie)) {
      throw new Error('Production cookie attributes were not preserved through the Next proxy');
    }
    expectStatus(await client.request('GET', '/api/v1/public/events/festival-masterplay-2027'), 403, 'MFA_REQUIRED');
    const enrollment = expectStatus(await client.mutation('POST', '/api/v1/auth/mfa/enroll', {}), 201);
    const secret = new URL(enrollment.provisioningUri).searchParams.get('secret');
    if (!secret) throw new Error('MFA provisioning secret is missing');
    const { totp } = databaseRequire(path.join(root, 'apps/api/dist/identity/totp.js'));
    const confirmed = expectStatus(await client.mutation('POST', '/api/v1/auth/mfa/confirm', { code: totp(secret) }), 201);
    if (!confirmed.user.mfaVerified) throw new Error('MFA confirmation did not verify the session');

    const publicEvent = expectStatus(await client.request('GET', '/api/v1/public/events/festival-masterplay-2027'), 200);
    if (publicEvent.slug !== 'festival-masterplay-2027' || !publicEvent.isFictitious) {
      throw new Error('Homologação public event projection mismatch');
    }
    const events = expectStatus(await client.request('GET', '/api/v1/events?limit=50'), 200);
    if (!events.items.some((event) => event.slug === publicEvent.slug)) throw new Error('Evento da homologação missing from internal list');
    const organizers = expectStatus(await client.request('GET', '/api/v1/organizers?limit=50'), 200);
    if (!organizers.items.some((organizer) => organizer.isFictitious)) throw new Error('Homologação organizer missing');

    const beforeLocks = await rootClient.query(`SELECT
      (SELECT count(*)::int FROM "audit_logs") AS audit,
      (SELECT count(*)::int FROM "idempotency_keys") AS idempotency`);
    const lockedInput = { legalName: 'Bloqueio Remoto Homologação', taxId: 'HOMOLOGACAO-BLOQUEIO-001' };
    const lockedKey = randomUUID();
    expectStatus(await client.mutation('POST', '/api/v1/organizers', lockedInput, lockedKey), 503, 'REAL_WORKFLOW_LOCKED');
    expectStatus(await client.mutation('POST', '/api/v1/organizers', lockedInput, lockedKey), 503, 'REAL_WORKFLOW_LOCKED');
    expectStatus(await client.request('GET', `/api/v1/event-documents/${randomUUID()}/download`), 503, 'REAL_WORKFLOW_LOCKED');
    const afterLocks = await rootClient.query(`SELECT
      (SELECT count(*)::int FROM "audit_logs") AS audit,
      (SELECT count(*)::int FROM "idempotency_keys") AS idempotency`);
    if (afterLocks.rows[0].audit !== beforeLocks.rows[0].audit
      || afterLocks.rows[0].idempotency !== beforeLocks.rows[0].idempotency) {
      throw new Error('A locked homologação request reached business audit or idempotency writes');
    }

    const oldSession = client.cookie('jp2_session');
    const refreshed = expectStatus(await client.mutation('POST', '/api/v1/auth/session/refresh', {}), 201);
    if (!refreshed.user.mfaVerified) throw new Error('Session rotation lost MFA verification');
    expectStatus(await client.request('GET', '/api/v1/auth/session', undefined, {
      cookie: `jp2_session=${oldSession}`,
    }), 401, 'SESSION_INVALID');
    expectStatus(await client.mutation('POST', '/api/v1/auth/logout', {}), 204);

    // Simulate stale development credentials in a synthetic identity. The homologação
    // guard rejects its existing session even before the reseed disables it.
    const { createOpaqueToken, createCsrfToken } = databaseRequire(path.join(root, 'apps/api/dist/identity/token.js'));
    const staleId = randomUUID();
    const staleSession = createOpaqueToken(staleId);
    const staleCsrf = createCsrfToken();
    await rootClient.query(`UPDATE "users" SET
      "password_hash" = (SELECT "password_hash" FROM "users" WHERE "email_normalized" = 'master@masterplay.local'),
      "status" = 'ACTIVE', "mfa_enabled" = true
      WHERE "email_normalized" = 'operator@masterplay.local'`);
    await rootClient.query(`INSERT INTO "sessions" (
      "id", "user_id", "refresh_token_hash", "csrf_token_hash", "mfa_verified_at", "expires_at", "updated_at"
    ) SELECT $1, "id", $2, $3, now(), now() + interval '1 hour', now()
      FROM "users" WHERE "email_normalized" = 'operator@masterplay.local'`,
    [staleId, staleSession.hash, staleCsrf.hash]);
    await rootClient.query(`INSERT INTO "mfa_enrollments" (
      "user_id", "method", "secret_encrypted", "status", "verified_at", "updated_at"
    ) SELECT "id", 'TOTP', 'stale', 'ACTIVE', now(), now()
      FROM "users" WHERE "email_normalized" = 'operator@masterplay.local'`);
    await rootClient.query(`INSERT INTO "user_roles" ("user_id", "role_id", "granted_by")
      SELECT operator."id", role."id", master."id" FROM "users" AS operator, "roles" AS role, "users" AS master
      WHERE operator."email_normalized" = 'operator@masterplay.local'
        AND role."code" = 'operator_global' AND master."email_normalized" = 'master@masterplay.local'`);
    const staleClient = new SmokeClient(webOrigin, webOrigin);
    staleClient.cookies.set('jp2_session', staleSession.token);
    expectStatus(await staleClient.request('GET', '/api/v1/events'), 401, 'SESSION_INVALID');

    const preservedBefore = await rootClient.query(`SELECT
      (SELECT "mfa_enabled" FROM "users" WHERE "email_normalized" = 'master@masterplay.local') AS enabled,
      (SELECT count(*)::int FROM "mfa_enrollments" AS enrollment JOIN "users" AS users ON users."id" = enrollment."user_id"
        WHERE users."email_normalized" = 'master@masterplay.local'
          AND enrollment."status" = 'ACTIVE' AND enrollment."revoked_at" IS NULL) AS enrollments`);
    await run(process.execPath, [path.join(root, 'scripts/render/bootstrap.mjs')], { env });
    const counts = await rootClient.query(`SELECT
      (SELECT count(*)::int FROM "users" WHERE "email_normalized" = 'master@masterplay.local') AS users,
      (SELECT count(*)::int FROM "organizers" WHERE "legal_name" = 'JP2 BUSINESS Holdings') AS organizers,
      (SELECT count(*)::int FROM "events" WHERE "slug" = 'festival-masterplay-2027') AS events,
      (SELECT count(*)::int FROM "event_revisions" AS revision
        JOIN "events" AS event ON event."id" = revision."event_id"
        WHERE event."slug" = 'festival-masterplay-2027') AS revisions,
      (SELECT count(*)::int FROM "_prisma_migrations"
        WHERE "finished_at" IS NULL OR "rolled_back_at" IS NOT NULL) AS unfinished_migrations`);
    const actual = counts.rows[0];
    if (actual.users !== 1 || actual.organizers !== 1 || actual.events !== 1 || actual.revisions !== 1
      || actual.unfinished_migrations !== 0) {
      throw new Error(`Bootstrap was not idempotent: ${JSON.stringify(actual)}`);
    }
    const reconciled = await rootClient.query(`SELECT
      (SELECT "status" FROM "users" WHERE "email_normalized" = 'operator@masterplay.local') AS operator_status,
      (SELECT "password_hash" IS NULL FROM "users" WHERE "email_normalized" = 'operator@masterplay.local') AS operator_password_null,
      (SELECT "mfa_enabled" FROM "users" WHERE "email_normalized" = 'operator@masterplay.local') AS operator_mfa,
      (SELECT count(*)::int FROM "sessions" AS session JOIN "users" AS users ON users."id" = session."user_id"
        WHERE users."email_normalized" = 'operator@masterplay.local' AND session."revoked_at" IS NULL) AS operator_sessions,
      (SELECT count(*)::int FROM "mfa_enrollments" AS enrollment JOIN "users" AS users ON users."id" = enrollment."user_id"
        WHERE users."email_normalized" = 'operator@masterplay.local' AND enrollment."revoked_at" IS NULL) AS operator_enrollments,
      (SELECT count(*)::int FROM "user_roles" AS role_grant JOIN "users" AS users ON users."id" = role_grant."user_id"
        WHERE users."email_normalized" = 'operator@masterplay.local' AND role_grant."revoked_at" IS NULL) AS operator_roles,
      (SELECT "mfa_enabled" FROM "users" WHERE "email_normalized" = 'master@masterplay.local') AS master_mfa,
      (SELECT count(*)::int FROM "mfa_enrollments" AS enrollment JOIN "users" AS users ON users."id" = enrollment."user_id"
        WHERE users."email_normalized" = 'master@masterplay.local'
          AND enrollment."status" = 'ACTIVE' AND enrollment."revoked_at" IS NULL) AS master_enrollments`);
    const state = reconciled.rows[0];
    if (state.operator_status !== 'PENDING_VERIFICATION' || !state.operator_password_null || state.operator_mfa
      || state.operator_sessions !== 0 || state.operator_enrollments !== 0 || state.operator_roles !== 0) {
      throw new Error(`Synthetic identity was not disabled: ${JSON.stringify(state)}`);
    }
    if (!state.master_mfa || state.master_enrollments !== preservedBefore.rows[0].enrollments
      || !preservedBefore.rows[0].enabled) {
      throw new Error('Same-password reseed did not preserve a homologação MFA enrollment');
    }
    expectStatus(await staleClient.request('GET', '/api/v1/events'), 401, 'SESSION_INVALID');
    expectStatus(await anonymous.mutation('POST', '/api/v1/auth/login', {
      email: 'operator@masterplay.local', password: homologacaoPassword,
    }), 401, 'INVALID_CREDENTIALS');

    const role = await rootClient.query(`SELECT rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolcanlogin, rolinherit
      FROM pg_roles WHERE rolname = 'jp2_runtime'`);
    if (!role.rows[0] || role.rows[0].rolsuper || role.rows[0].rolcreaterole || role.rows[0].rolcreatedb
      || role.rows[0].rolbypassrls || !role.rows[0].rolcanlogin || role.rows[0].rolinherit) {
      throw new Error('Runtime role has unsafe attributes');
    }
    const restrictedAdmin = new Client({ connectionString: adminUrl });
    await restrictedAdmin.connect();
    try {
      // The admin inherits the definer/runtime policies. Public event reads are
      // therefore expected; an internal-only table proves FORCE RLS still applies.
      await restrictedAdmin.query("SELECT set_config('app.is_internal', 'false', false)");
      const visible = await restrictedAdmin.query('SELECT count(*)::int AS count FROM "audit_logs"');
      if (visible.rows[0].count !== 0) throw new Error('FORCE RLS did not constrain the non-superuser table owner');
    } finally {
      await restrictedAdmin.end();
    }

    // A real password change revokes sessions and MFA; the old password and an
    // already-issued cookie must both stop working immediately after reseed.
    const rotationClient = new SmokeClient(webOrigin, webOrigin);
    const beforeRotation = expectStatus(await rotationClient.mutation('POST', '/api/v1/auth/login', {
      email: 'master@masterplay.local', password: homologacaoPassword,
    }), 200);
    if (!beforeRotation.mfaRequired || beforeRotation.mfaEnrollmentRequired) {
      throw new Error('Same-password reseed unexpectedly reset MFA');
    }
    const rotationEnv = {...env, HOMOLOGACAO_MASTER_PASSWORD: rotatedPassword};
    currentEnv = rotationEnv;
    await run(process.execPath, [path.join(root, 'scripts/render/bootstrap.mjs')], { env: rotationEnv });
    const rotated = await rootClient.query(`SELECT
      (SELECT "mfa_enabled" FROM "users" WHERE "email_normalized" = 'master@masterplay.local') AS mfa_enabled,
      (SELECT count(*)::int FROM "sessions" AS session JOIN "users" AS users ON users."id" = session."user_id"
        WHERE users."email_normalized" = 'master@masterplay.local' AND session."revoked_at" IS NULL) AS sessions,
      (SELECT count(*)::int FROM "mfa_enrollments" AS enrollment JOIN "users" AS users ON users."id" = enrollment."user_id"
        WHERE users."email_normalized" = 'master@masterplay.local' AND enrollment."revoked_at" IS NULL) AS enrollments`);
    if (rotated.rows[0].mfa_enabled || rotated.rows[0].sessions !== 0 || rotated.rows[0].enrollments !== 0) {
      throw new Error(`Password rotation left active credentials: ${JSON.stringify(rotated.rows[0])}`);
    }
    expectStatus(await rotationClient.request('GET', '/api/v1/auth/session'), 401, 'SESSION_INVALID');
    expectStatus(await anonymous.mutation('POST', '/api/v1/auth/login', {
      email: 'master@masterplay.local', password: homologacaoPassword,
    }), 401, 'INVALID_CREDENTIALS');
    const rotatedClient = new SmokeClient(webOrigin, webOrigin);
    const rotatedLogin = expectStatus(await rotatedClient.mutation('POST', '/api/v1/auth/login', {
      email: 'master@masterplay.local', password: rotatedPassword,
    }), 200);
    if (!rotatedLogin.mfaEnrollmentRequired) throw new Error('Rotated homologação password did not require fresh MFA enrollment');
    expectStatus(await rotatedClient.mutation('POST', '/api/v1/auth/logout', {}), 204);

    // Foreign identities, key mismatch and residual data must all fail before
    // migrations/seeds and must not replace the current master password hash.
    await rootClient.query(`INSERT INTO "users" (
      "email_normalized", "email", "full_name", "password_hash", "status", "updated_at"
    ) VALUES ('outside@jp2.invalid', 'outside@jp2.invalid', 'Outside Identity', NULL, 'ACTIVE', now())`);
    const hashBeforeCollision = await rootClient.query(
      'SELECT "password_hash" FROM "users" WHERE "email_normalized" = \'master@masterplay.local\'',
    );
    const collisionEnv = {...rotationEnv, HOMOLOGACAO_MASTER_PASSWORD: 'Render-Homologacao-Collision-2027!'};
    currentEnv = collisionEnv;
    await expectBootstrapRefusal(collisionEnv, 'user identities');
    const hashAfterCollision = await rootClient.query(
      'SELECT "password_hash" FROM "users" WHERE "email_normalized" = \'master@masterplay.local\'',
    );
    if (hashAfterCollision.rows[0].password_hash !== hashBeforeCollision.rows[0].password_hash) {
      throw new Error('Collision rejection changed a homologação master password');
    }

    const markerBeforeWrongKey = await rootClient.query(
      'SELECT key_fingerprint FROM public.homologacao_runtime_state',
    );
    const wrongKeyEnv = {
      ...rotationEnv,
      AUTH_ENCRYPTION_KEY: Buffer.alloc(32, 0x42).toString('base64'),
      HOMOLOGACAO_MASTER_PASSWORD: 'Render-Homologacao-Wrong-Key-2027!',
    };
    currentEnv = wrongKeyEnv;
    await expectBootstrapRefusal(wrongKeyEnv, 'database marker');
    const markerAfterWrongKey = await rootClient.query(
      'SELECT key_fingerprint FROM public.homologacao_runtime_state',
    );
    const hashAfterWrongKey = await rootClient.query(
      'SELECT "password_hash" FROM "users" WHERE "email_normalized" = \'master@masterplay.local\'',
    );
    if (markerAfterWrongKey.rows[0].key_fingerprint !== markerBeforeWrongKey.rows[0].key_fingerprint
      || hashAfterWrongKey.rows[0].password_hash !== hashBeforeCollision.rows[0].password_hash) {
      throw new Error('Wrong-key refusal changed a homologação marker or master password');
    }
    await rootClient.query('DELETE FROM public.users WHERE email_normalized = \'outside@jp2.invalid\'');

    await rootClient.query(`INSERT INTO public.roles (code, name, profile_type, scope, is_system)
      VALUES ('outside_role', 'Outside Role', 'INTERNAL_OPERATOR', 'GLOBAL', false)`);
    const residualRoleEnv = {...rotationEnv, HOMOLOGACAO_MASTER_PASSWORD: 'Render-Homologacao-Residual-Role-2027!'};
    currentEnv = residualRoleEnv;
    await expectBootstrapRefusal(residualRoleEnv, 'catalog entries in roles');
    const residualRole = await rootClient.query(
      "SELECT count(*)::int AS count FROM public.roles WHERE code = 'outside_role'",
    );
    const hashAfterResidualRole = await rootClient.query(
      'SELECT "password_hash" FROM "users" WHERE "email_normalized" = \'master@masterplay.local\'',
    );
    if (residualRole.rows[0].count !== 1
      || hashAfterResidualRole.rows[0].password_hash !== hashBeforeCollision.rows[0].password_hash) {
      throw new Error('Residual catalog refusal changed data or the master password');
    }
    await rootClient.query("DELETE FROM public.roles WHERE code = 'outside_role'");

    await rootClient.query(`INSERT INTO public.sectors (event_id, organizer_id, name, updated_at)
      SELECT id, organizer_id, 'Residual Sector', now() FROM public.events
      WHERE slug = 'festival-masterplay-2027'`);
    const residualSectorEnv = {...rotationEnv, HOMOLOGACAO_MASTER_PASSWORD: 'Render-Homologacao-Residual-Sector-2027!'};
    currentEnv = residualSectorEnv;
    await expectBootstrapRefusal(residualSectorEnv, 'residual business/configuration data in');
    const residualSector = await rootClient.query(
      "SELECT count(*)::int AS count FROM public.sectors WHERE name = 'Residual Sector'",
    );
    const hashAfterResidualSector = await rootClient.query(
      'SELECT "password_hash" FROM "users" WHERE "email_normalized" = \'master@masterplay.local\'',
    );
    if (residualSector.rows[0].count !== 1
      || hashAfterResidualSector.rows[0].password_hash !== hashBeforeCollision.rows[0].password_hash) {
      throw new Error('Residual business-data refusal changed data or the master password');
    }
    await rootClient.query("DELETE FROM public.sectors WHERE name = 'Residual Sector'");

    await rootClient.query(`INSERT INTO public.idempotency_keys (
      principal_id, organizer_id, endpoint, key, request_hash, expires_at, updated_at
    ) SELECT id, NULL, '/api/v1/organizers', 'residual-key', repeat('0', 64),
      now() + interval '1 hour', now() FROM public.users WHERE email_normalized = 'master@masterplay.local'`);
    const residualIdempotencyEnv = {
      ...rotationEnv, HOMOLOGACAO_MASTER_PASSWORD: 'Render-Homologacao-Residual-Idempotency-2027!',
    };
    currentEnv = residualIdempotencyEnv;
    await expectBootstrapRefusal(residualIdempotencyEnv, 'idempotency_keys');
    const residualIdempotency = await rootClient.query(
      "SELECT count(*)::int AS count FROM public.idempotency_keys WHERE key = 'residual-key'",
    );
    const hashAfterResidualIdempotency = await rootClient.query(
      'SELECT "password_hash" FROM "users" WHERE "email_normalized" = \'master@masterplay.local\'',
    );
    if (residualIdempotency.rows[0].count !== 1
      || hashAfterResidualIdempotency.rows[0].password_hash !== hashBeforeCollision.rows[0].password_hash) {
      throw new Error('Residual idempotency refusal changed data or the master password');
    }
    await rootClient.query("DELETE FROM public.idempotency_keys WHERE key = 'residual-key'");
    currentEnv = rotationEnv;

    console.log('Production-like Render homologação passed: standalone preflight, owner without CREATEROLE, TLS-only pg+Prisma, no plaintext fallback, pre-migration shared/partial/routine/type database refusal, protected keyed marker, same-origin proxy, secure cookies, single-account login+MFA, RLS reads, business/audit/idempotency locks, session rotation, idempotent reseed, stale credential revocation, password rotation and identity/key/catalog/business/idempotency residue refusal.');
  } finally {
    for (const record of children.reverse()) await stop(record).catch(() => {});
    if (rootClient) await rootClient.end().catch(() => {});
    await pg.stop().catch(() => {});
    await rm(databaseDir, { recursive: true, force: true });
    await rm(storageDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(redact(error instanceof Error ? error.stack ?? error.message : 'Render homologação test failed', currentEnv));
  process.exitCode = 1;
});
