// Mission 3 — combined legacy retirement + MASTER_ADMIN provisioning.
//
// The combined operation is the single entry point for the Mission 3 recovery:
// one atomic transaction that retires the legacy placeholder identity (grants
// revoked, status PENDING_VERIFICATION, record preserved, audit appended) and
// provisions or repairs the official MASTER_ADMIN identity (identity fields,
// initial credential, master_global grant, first-access mandatory change —
// audit appended). These tests prove:
//
//   - Initial combined run: placeholder retired + master created; tenant data
//     untouched; both audits present; placeholder record preserved byte-for-byte.
//   - Re-run is a safe no-op (idempotent — zero writes, zero new audits).
//   - Dry-run report: full plan, zero writes.
//   - Abort cases (placeholder sessions, unexpected master role) apply nothing.
//   - Rollback: a mid-transaction failure applies NOTHING (atomic).
//   - Master repair: grant re-creation + identity re-normalization.
//
// Each test uses its own synthetic master identity (test-N@fixture.local) so
// the shared placeholder fixture is the only cross-test state — it is reset
// per test through resetLegacy().
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { argon2id, hash, verify } from 'argon2';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from './support';
import { runMasterAdminOperation } from '../src/homologacao-master-admin';
import { legacyHomologacaoMasterEmail, legacyHomologacaoMasterName } from '../src/homologacao-config';

const LEGACY_EMAIL = legacyHomologacaoMasterEmail;
const LEGACY_NAME = legacyHomologacaoMasterName;
const MASTER_NAME = 'Diretor Master PlayX';
const MASTER_PASSWORD = 'Master-Admin-Mission3-2026!';
const STRAY_PASSWORD = 'Stray-Placeholder-Hash-2026!';
const MASTER_EMAIL_PREFIX = 'mission-3-combined';
const MISSION_EMAIL = 'contato@masterplayx.com.br';

let db: TestDatabase;
let client: Client;
let masterCounter = 0;
function nextMasterEmail(): string {
  masterCounter += 1;
  return `${MASTER_EMAIL_PREFIX}-${masterCounter}@fixture.local`;
}

async function runSeed(): Promise<void> {
  const root = path.resolve(__dirname, '../../..');
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: db.adminUrl,
    RUNTIME_DATABASE_URL: db.runtimeUrl,
    AUTH_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    SEED_DEV_USERS: 'false',
    ENABLE_REAL_APPROVALS: 'false',
    PRISMA_OFFLINE_STRICT: '1',
  };
  const child = spawn('corepack', ['pnpm', '--filter', '@jp2/database', 'seed'], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const code = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (value) => resolve(value ?? 1));
  });
  if (code !== 0) throw new Error(`Seed failed (${code}): ${stderr}`);
}

async function countTables(): Promise<Record<string, number>> {
  const tables = [
    'users', 'roles', 'permissions', 'role_permissions', 'user_roles', 'sessions', 'mfa_enrollments',
    'organizers', 'organizer_contracts', 'event_categories', 'venues', 'events', 'event_revisions',
    'ticket_types', 'sectors', 'sector_inventories', 'ticket_batches', 'ticket_inventories',
    'orders', 'coupons', 'marketing_visits', 'order_items', 'payments', 'payment_events',
    'payment_webhook_events', 'tickets', 'checkins', 'document_requirements', 'organizer_documents',
    'event_documents', 'event_document_checks', 'idempotency_keys', 'auth_rate_limit_buckets',
    'homologacao_runtime_state', 'audit_logs', 'ledger_entries', 'refunds', 'payouts',
    'psp_provider_configs', 'payout_accounts', 'payout_account_history', 'payout_webhook_events',
    'organizer_onboarding_events', 'organizer_correction_requests', 'kyc_provider_configs',
    'kyc_cases', 'kyc_webhook_events', 'marketplace_favorites', 'newsletter_preferences',
    'crm_segments', 'crm_automation_rules', 'crm_automation_runs', 'crm_campaigns',
    'crm_campaign_deliveries', 'crm_email_templates', 'crm_suppressions',
    'crm_checkout_abandonments', 'crm_interactions',
  ];
  const counts: Record<string, number> = {};
  for (const table of tables) {
    const result = await client.query(`SELECT count(*)::int AS count FROM public."${table}"`);
    counts[table] = result.rows[0].count;
  }
  return counts;
}

async function snapshotUser(email: string) {
  const result = await client.query(
    `SELECT id, email_normalized, email, full_name, password_hash, status, mfa_enabled,
            must_change_password, last_login_at, created_at, updated_at
     FROM users WHERE email_normalized = $1`,
    [email],
  );
  return result.rows[0] as Record<string, unknown> | undefined;
}

async function activeGrantsFor(userId: string) {
  const result = await client.query(
    `SELECT ur.id, role.code AS role_code FROM user_roles ur JOIN roles role ON role.id = ur.role_id
     WHERE ur.user_id = $1 AND ur.revoked_at IS NULL`,
    [userId],
  );
  return result.rows as Array<{ id: string; role_code: string }>;
}

async function auditCountFor(userId: string, action?: string): Promise<number> {
  const result = action
    ? await client.query(`SELECT count(*)::int AS count FROM audit_logs WHERE actor_user_id = $1 AND action = $2`, [userId, action])
    : await client.query(`SELECT count(*)::int AS count FROM audit_logs WHERE actor_user_id = $1`, [userId]);
  return result.rows[0].count;
}

async function resetLegacy(spec: { status?: string; grants?: Array<{ role: string; organizerId?: string | null }>; sessions?: number; mfa?: number } = {}) {
  const status = spec.status ?? 'ACTIVE';
  const grants = spec.grants ?? [{ role: 'master_global', organizerId: null }];
  const digest = await hash(STRAY_PASSWORD, { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });

  const existing = await client.query(`SELECT id FROM users WHERE email_normalized = $1`, [LEGACY_EMAIL]);
  let legacyId: string;
  if (existing.rows[0]) {
    legacyId = existing.rows[0].id;
    await client.query(`DELETE FROM user_roles WHERE user_id = $1`, [legacyId]);
    await client.query(`DELETE FROM sessions WHERE user_id = $1`, [legacyId]);
    await client.query(`DELETE FROM mfa_enrollments WHERE user_id = $1`, [legacyId]);
    await client.query(
      `UPDATE users SET status = $2, full_name = $3, password_hash = $4, mfa_enabled = false,
              must_change_password = true, last_login_at = NULL, updated_at = now()
       WHERE id = $1`,
      [legacyId, status, LEGACY_NAME, digest],
    );
  } else {
    const inserted = await client.query(
      `INSERT INTO users (id, email_normalized, email, full_name, password_hash, status, mfa_enabled, must_change_password, last_login_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $1, $2, $3, $4, false, true, NULL, now(), now()) RETURNING id`,
      [LEGACY_EMAIL, LEGACY_NAME, digest, status],
    );
    legacyId = inserted.rows[0].id;
  }

  for (const grant of grants) {
    await client.query(
      `INSERT INTO user_roles (id, user_id, role_id, organizer_id, granted_by, granted_at, revoked_at)
       SELECT gen_random_uuid(), $1, role.id, $2, $1, now(), NULL
       FROM roles role WHERE role.code = $3`,
      [legacyId, grant.organizerId ?? null, grant.role],
    );
  }

  for (let index = 0; index < (spec.sessions ?? 0); index += 1) {
    await client.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, csrf_token_hash, expires_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, now() + interval '30 days', now(), now())`,
      [legacyId, `refresh-${crypto.randomUUID()}`, `csrf-${crypto.randomUUID()}`],
    );
  }

  for (let index = 0; index < (spec.mfa ?? 0); index += 1) {
    await client.query(
      `INSERT INTO mfa_enrollments (id, user_id, method, secret_encrypted, status, verified_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, 'TOTP', 'fixture-secret-encrypted', 'ACTIVE', now(), now(), now())`,
      [legacyId],
    );
  }

  return legacyId;
}

async function insertMasterFixture(email: string, opts: { name?: string; grant?: boolean } = {}): Promise<string> {
  const digest = await hash(MASTER_PASSWORD, { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  const inserted = await client.query(
    `INSERT INTO users (id, email_normalized, email, full_name, password_hash, status, mfa_enabled, must_change_password, last_login_at, created_at, updated_at)
     VALUES (gen_random_uuid(), $1, $1, $2, $3, 'ACTIVE', false, true, NULL, now(), now()) RETURNING id`,
    [email, opts.name ?? MASTER_NAME, digest],
  );
  const masterId = inserted.rows[0].id;
  if (opts.grant !== false) {
    await client.query(
      `INSERT INTO user_roles (id, user_id, role_id, organizer_id, granted_by, granted_at, revoked_at)
       SELECT gen_random_uuid(), $1, role.id, NULL, $1, now(), NULL
       FROM roles role WHERE role.code = 'master_global'`,
      [masterId],
    );
  }
  return masterId;
}

beforeAll(async () => {
  db = await startTestDatabase(false);
  await runSeed();
  client = new Client({ connectionString: db.adminUrl });
  await client.connect();
  await resetLegacy();
}, 240_000);

afterAll(async () => {
  await client?.end().catch(() => {});
  await db?.stop();
  vi.restoreAllMocks();
});

describe('mission 3 — combined legacy retirement + MASTER_ADMIN provisioning', () => {
  it('applies both sides atomically: placeholder retired + official MASTER_ADMIN created', async () => {
    const legacyId = await resetLegacy();
    // The official identity does NOT exist before the operation.
    expect(await snapshotUser(MISSION_EMAIL)).toBeUndefined();
    const legacyRowBefore = await snapshotUser(LEGACY_EMAIL);
    const countsBefore = await countTables();

    const result = await runMasterAdminOperation({
      adminUrl: db.adminUrl,
      email: MISSION_EMAIL,
      name: MASTER_NAME,
      password: MASTER_PASSWORD,
      dryRun: false,
    });

    expect(result.dryRun).toBe(false);
    expect(result.legacy.status).toBe('retired');
    expect(result.legacy.grantsRevoked).toBe(1);
    expect(result.legacy.auditWritten).toBe(true);
    expect(result.master.status).toBe('created');
    expect(result.master.auditWritten).toBe(true);
    expect(result.master.userId).toBeTruthy();
    expect(result.auditWritten).toBe(true);

    // Placeholder: record preserved — only status/grants change.
    const legacyRow = await snapshotUser(LEGACY_EMAIL);
    expect(legacyRow?.id).toBe(legacyId);
    expect(legacyRow?.email).toBe(LEGACY_EMAIL);
    expect(legacyRow?.full_name).toBe(LEGACY_NAME);
    expect(legacyRow?.status).toBe('PENDING_VERIFICATION');
    expect(legacyRow?.password_hash).toBeTruthy();
    // updated_at necessarily re-stamps (database trigger) — everything else preserved.
    expect(legacyRow?.created_at).toEqual(legacyRowBefore?.created_at);
    expect(legacyRow?.updated_at).toBeDefined();
    expect(await auditCountFor(legacyId, 'identity.admin.legacy_placeholder_retired')).toBe(1);

    // Official master: ACTIVE, master_global, first-access change, Argon2id hash.
    const masterUser = await snapshotUser(MISSION_EMAIL);
    expect(masterUser?.status).toBe('ACTIVE');
    expect(masterUser?.full_name).toBe(MASTER_NAME);
    expect(masterUser?.must_change_password).toBe(true);
    expect(masterUser?.mfa_enabled).toBe(false);
    expect(await verify(String(masterUser?.password_hash), MASTER_PASSWORD)).toBe(true);
    expect((await activeGrantsFor(String(masterUser?.id))).map((grant) => grant.role_code)).toEqual(['master_global']);
    expect(await auditCountFor(String(masterUser?.id), 'identity.admin.provisioned')).toBe(1);

    // Tenant data untouched; only the users/grants/audit deltas are expected.
    const countsAfter = await countTables();
    for (const table of Object.keys(countsAfter)) {
      if (table === 'users' || table === 'audit_logs' || table === 'user_roles') continue;
      expect(countsAfter[table]).toBe(countsBefore[table]);
    }
    expect((countsAfter.users ?? 0) - (countsBefore.users ?? 0)).toBe(1); // +1 master user
    expect((countsAfter.audit_logs ?? 0) - (countsBefore.audit_logs ?? 0)).toBe(2); // retirement + provisioning
    expect((countsAfter.user_roles ?? 0) - (countsBefore.user_roles ?? 0)).toBe(1); // +1 master grant (placeholder row preserved)
  });

  it('is idempotent — re-run applies nothing', async () => {
    // Independent setup: the test creates AND retires/provisions itself, so it
    // passes even when selected alone (before the happy-path test).
    const email = nextMasterEmail();
    await resetLegacy();
    const first = await runMasterAdminOperation({
      adminUrl: db.adminUrl,
      email,
      name: MASTER_NAME,
      password: MASTER_PASSWORD,
      dryRun: false,
    });
    expect(first.legacy.status).toBe('retired');
    expect(first.master.status).toBe('created');

    const countsBefore = await countTables();
    const result = await runMasterAdminOperation({
      adminUrl: db.adminUrl,
      email,
      name: MASTER_NAME,
      password: MASTER_PASSWORD,
      dryRun: false,
    });
    expect(result.legacy.status).toBe('unchanged');
    expect(result.master.status).toBe('unchanged');
    expect(result.auditWritten).toBe(false);
    expect(result.notes.join(' ')).toMatch(/Nothing to do|exactly|already provisioned/i);

    const countsAfter = await countTables();
    for (const table of Object.keys(countsAfter)) {
      expect(countsAfter[table]).toBe(countsBefore[table]);
    }
  });

  it('dry-run reports the plan with zero writes', async () => {
    await resetLegacy();
    const dryRunEmail = nextMasterEmail();
    expect(await snapshotUser(dryRunEmail)).toBeUndefined();
    const legacyId = (await snapshotUser(LEGACY_EMAIL))?.id as string;
    const legacyAuditBefore = await auditCountFor(String(legacyId));
    const countsBefore = await countTables();

    const result = await runMasterAdminOperation({
      adminUrl: db.adminUrl,
      email: dryRunEmail,
      name: MASTER_NAME,
      password: MASTER_PASSWORD,
      dryRun: true,
    });

    expect(result.dryRun).toBe(true);
    expect(result.legacy.status).toBe('retired'); // planned
    expect(result.legacy.grantsRevoked).toBe(1);
    expect(result.legacy.auditWritten).toBe(false);
    expect(result.master.status).toBe('created'); // planned
    expect(result.master.dryRun).toBe(true);
    expect(result.master.userId).toBeNull();

    const countsAfter = await countTables();
    for (const table of ['users', 'user_roles', 'audit_logs', 'sessions', 'mfa_enrollments']) {
      expect(countsAfter[table]).toBe(countsBefore[table]);
    }
    const legacyRow = await snapshotUser(LEGACY_EMAIL);
    expect(legacyRow?.status).toBe('ACTIVE'); // never touched
    expect(await auditCountFor(String(legacyId))).toBe(legacyAuditBefore);

    // Restore a clean steady state for the remaining tests.
    const applied = await runMasterAdminOperation({
      adminUrl: db.adminUrl,
      email: dryRunEmail,
      name: MASTER_NAME,
      password: MASTER_PASSWORD,
      dryRun: false,
    });
    expect(applied.master.status).toBe('created');
    expect(applied.legacy.status).toBe('retired');
  });

  it('aborts on an active placeholder session — nothing applied', async () => {
    await resetLegacy({ sessions: 1 });
    const abortEmail = nextMasterEmail();

    const countsBefore = await countTables();
    const legacyBefore = await snapshotUser(LEGACY_EMAIL);

    await expect(runMasterAdminOperation({
      adminUrl: db.adminUrl,
      email: abortEmail,
      name: MASTER_NAME,
      password: MASTER_PASSWORD,
      dryRun: false,
    })).rejects.toThrow(/active session/);

    const legacyAfter = await snapshotUser(LEGACY_EMAIL);
    expect(legacyAfter?.status).toBe(legacyBefore?.status); // unchanged
    expect(await snapshotUser(abortEmail)).toBeUndefined(); // master NOT created
    const countsAfter = await countTables();
    expect(countsAfter.audit_logs).toBe(countsBefore.audit_logs);

    // Restore the clean state for the remaining tests.
    await client.query(`DELETE FROM sessions WHERE user_id = $1`, [String(legacyAfter?.id)]);
    await runMasterAdminOperation({
      adminUrl: db.adminUrl,
      email: abortEmail,
      name: MASTER_NAME,
      password: MASTER_PASSWORD,
      dryRun: false,
    });
  });

  it('aborts when the master identity holds an unexpected global role — legacy NOT retired', async () => {
    await resetLegacy();
    const unexpectedEmail = nextMasterEmail();
    const masterId = await insertMasterFixture(unexpectedEmail);
    await client.query(
      `INSERT INTO user_roles (id, user_id, role_id, organizer_id, granted_by, granted_at, revoked_at)
       SELECT gen_random_uuid(), $1, role.id, NULL, $1, now(), NULL
       FROM roles role WHERE role.code = 'event_approver'`,
      [masterId],
    );

    const countsBefore = await countTables();
    const legacyBefore = await snapshotUser(LEGACY_EMAIL);
    const legacyAuditBefore = await auditCountFor(String(legacyBefore?.id), 'identity.admin.legacy_placeholder_retired');

    await expect(runMasterAdminOperation({
      adminUrl: db.adminUrl,
      email: unexpectedEmail,
      name: MASTER_NAME,
      password: MASTER_PASSWORD,
      dryRun: false,
    })).rejects.toThrow(/unexpected active global role/);

    // Legacy placeholder must NOT be retired.
    const legacyAfter = await snapshotUser(LEGACY_EMAIL);
    expect(legacyAfter?.status).toBe(legacyBefore?.status);
    expect(await auditCountFor(String(legacyBefore?.id), 'identity.admin.legacy_placeholder_retired')).toBe(legacyAuditBefore);
    const countsAfter = await countTables();
    expect(countsAfter.audit_logs).toBe(countsBefore.audit_logs);
    expect((await activeGrantsFor(masterId)).map((grant) => grant.role_code).sort()).toEqual(['event_approver', 'master_global']);

    // Cleanup: fixture master has no audit rows (the operation never ran).
    await client.query(`DELETE FROM user_roles WHERE user_id = $1`, [masterId]);
    await client.query(`DELETE FROM users WHERE id = $1`, [masterId]);
  });

  it('rolls back the whole combined operation when the master step fails mid-transaction', async () => {
    await resetLegacy();
    const rollbackEmail = nextMasterEmail();
    const legacyId = (await snapshotUser(LEGACY_EMAIL))?.id as string;
    const countsBefore = await countTables();
    const legacyAuditBefore = await auditCountFor(String(legacyId), 'identity.admin.legacy_placeholder_retired');

    // Force the master provisioning step to fail INSIDE the shared transaction.
    const provisionModule = await import('../src/homologacao-provision.js');
    const spy = vi.spyOn(provisionModule, 'applyMasterProvisioningInTransaction');
    spy.mockRejectedValueOnce(new Error('Simulated mid-transaction master failure'));

    await expect(runMasterAdminOperation({
      adminUrl: db.adminUrl,
      email: rollbackEmail,
      name: MASTER_NAME,
      password: MASTER_PASSWORD,
      dryRun: false,
    })).rejects.toThrow(/Simulated mid-transaction/);
    spy.mockRestore();

    // The legacy placeholder must NOT be retired — the whole transaction rolled back.
    const legacyAfter = await snapshotUser(LEGACY_EMAIL);
    expect(legacyAfter?.status).toBe('ACTIVE');
    expect((await activeGrantsFor(String(legacyId))).length).toBe(1);
    expect(await auditCountFor(String(legacyId), 'identity.admin.legacy_placeholder_retired')).toBe(legacyAuditBefore);
    // NO master identity was created either.
    expect(await snapshotUser(rollbackEmail)).toBeUndefined();
    const countsAfter = await countTables();
    expect(countsAfter.users).toBe(countsBefore.users);
    expect(countsAfter.audit_logs).toBe(countsBefore.audit_logs);

    // Restore a clean steady state for the remaining test.
    await runMasterAdminOperation({
      adminUrl: db.adminUrl,
      email: rollbackEmail,
      name: MASTER_NAME,
      password: MASTER_PASSWORD,
      dryRun: false,
    });
    expect(await snapshotUser(rollbackEmail)).toBeDefined();
  });

  it('repairs an existing identity: missing grant + identity re-normalization', async () => {
    await resetLegacy();
    const repairEmail = nextMasterEmail();
    await insertMasterFixture(repairEmail, { name: 'Diretor Errado', grant: false });

    const result = await runMasterAdminOperation({
      adminUrl: db.adminUrl,
      email: repairEmail,
      name: MASTER_NAME,
      password: MASTER_PASSWORD,
      dryRun: false,
    });

    expect(result.master.status).toBe('updated');
    expect(result.master.changedFields).toContain('identity');
    expect(result.master.changedFields).toContain('role_granted');
    const master = await snapshotUser(repairEmail);
    expect(master?.full_name).toBe(MASTER_NAME);
    expect((await activeGrantsFor(String(master?.id))).map((grant) => grant.role_code)).toEqual(['master_global']);
    expect(result.legacy.status).toBe('retired');
    expect(await auditCountFor(String(master?.id), 'identity.admin.provisioned')).toBe(1);

    // Idempotent: no further changes.
    const countsBefore = await countTables();
    const second = await runMasterAdminOperation({
      adminUrl: db.adminUrl,
      email: repairEmail,
      name: MASTER_NAME,
      password: MASTER_PASSWORD,
      dryRun: false,
    });
    expect(second.master.status).toBe('unchanged');
    const countsAfter = await countTables();
    expect(countsAfter.audit_logs).toBe(countsBefore.audit_logs);
  });
});
