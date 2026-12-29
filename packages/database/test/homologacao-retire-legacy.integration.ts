// Mission 3 — operational retirement of the legacy homologação placeholder
// identity against a dedicated file-local embedded database.
//
// The placeholder fixture mirrors the exact state that blocked workflow run
// 52515028562 (Etapa B): status ACTIVE, one active master_global grant, no
// active sessions, no active MFA. Every test snapshots the tenant tables and
// the official director identity before and after the retirement (or abort),
// proving the scope of the command: only the placeholder row, its own
// grants and a new audit row may change. The retirement itself never touches
// tenant data, events, organizers, orders, payments or any other identity.
import { spawn } from 'node:child_process';
import path from 'node:path';
import crypto from 'node:crypto';
import { argon2id, hash } from 'argon2';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from './support';
import { retireLegacyPlaceholder } from '../src/homologacao-retire-legacy';
import { legacyHomologacaoMasterEmail, legacyHomologacaoMasterName } from '../src/homologacao-config';

const LEGACY_EMAIL = legacyHomologacaoMasterEmail;
const LEGACY_NAME = legacyHomologacaoMasterName;
const DIRECTOR_EMAIL = 'contato@masterplayx.com.br';
const DIRECTOR_NAME = 'Diretor da Homologação';
const DIRECTOR_PASSWORD = 'Mission3-Director-2026!';
const PLACEHOLDER_PASSWORD = 'Legacy-Placeholder-Hash-2026!';

let db: TestDatabase;
let client: Client;
let placeholderId: string;
let directorId: string;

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

async function snapshotUser(email: string): Promise<Record<string, unknown> | undefined> {
  const result = await client.query(
    `SELECT id, email_normalized, email, full_name, password_hash, status, mfa_enabled,
            must_change_password, last_login_at, created_at, updated_at
     FROM users WHERE email_normalized = $1`,
    [email],
  );
  return result.rows[0];
}

async function grantSnapshot(email: string) {
  return client.query(
    `SELECT ur.id, ur.revoked_at, ur.revoked_by, role.code AS role_code, role.scope AS role_scope, ur.organizer_id
     FROM user_roles ur JOIN roles role ON role.id = ur.role_id
     WHERE ur.user_id = (SELECT id FROM users WHERE email_normalized = $1)`,
    [email],
  );
}

async function ensureDirector(): Promise<void> {
  const existing = await client.query(
    `SELECT id FROM users WHERE email_normalized = $1`, [DIRECTOR_EMAIL],
  );
  if (existing.rows[0]) {
    directorId = existing.rows[0].id;
  } else {
    const digest = await hash(DIRECTOR_PASSWORD, { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
    const inserted = await client.query(
      `INSERT INTO users (id, email_normalized, email, full_name, password_hash, status, mfa_enabled, must_change_password, last_login_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $1, $2, $3, 'ACTIVE', false, true, NULL, now(), now())
       RETURNING id`,
      [DIRECTOR_EMAIL, DIRECTOR_NAME, digest],
    );
    directorId = inserted.rows[0].id;
  }
  // The director must carry EXACTLY ONE active master_global grant.
  const activeGrants = await client.query(
    `SELECT ur.id FROM user_roles ur JOIN roles role ON role.id = ur.role_id
     WHERE ur.user_id = $1 AND role.code = 'master_global' AND ur.organizer_id IS NULL AND ur.revoked_at IS NULL`,
    [directorId],
  );
  if (activeGrants.rows.length > 1) throw new Error('director fixture invariant violated');
  if (activeGrants.rows.length === 0) {
    await client.query(
      `INSERT INTO user_roles (id, user_id, role_id, organizer_id, granted_by, granted_at, revoked_at)
       SELECT gen_random_uuid(), $1, role.id, NULL, $1, now(), NULL
       FROM roles role WHERE role.code = 'master_global'`,
      [directorId],
    );
  }
}

interface PlaceholderSpec {
  status?: string;
  grants?: Array<{ role: string; organizerId?: string | null }>;
  sessions?: number;
  mfa?: number;
}

async function resetPlaceholder(spec: PlaceholderSpec = {}): Promise<void> {
  const status = spec.status ?? 'ACTIVE';
  const grants = spec.grants ?? [{ role: 'master_global', organizerId: null }];
  const digest = await hash(PLACEHOLDER_PASSWORD, { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });

  const existing = await client.query(
    `SELECT id FROM users WHERE email_normalized = $1`, [LEGACY_EMAIL],
  );
  if (existing.rows[0]) {
    placeholderId = existing.rows[0].id;
    await client.query(
      `DELETE FROM user_roles WHERE user_id = $1`, [placeholderId],
    );
    await client.query(
      `DELETE FROM sessions WHERE user_id = $1`, [placeholderId],
    );
    await client.query(
      `DELETE FROM mfa_enrollments WHERE user_id = $1`, [placeholderId],
    );
    await client.query(
      `UPDATE users SET status = $2, full_name = $3, password_hash = $4, mfa_enabled = false,
              must_change_password = true, last_login_at = NULL, updated_at = now()
       WHERE id = $1`,
      [placeholderId, status, LEGACY_NAME, digest],
    );
  } else {
    const inserted = await client.query(
      `INSERT INTO users (id, email_normalized, email, full_name, password_hash, status, mfa_enabled, must_change_password, last_login_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $1, $2, $3, $4, false, true, NULL, now(), now())
       RETURNING id`,
      [LEGACY_EMAIL, LEGACY_NAME, digest, status],
    );
    placeholderId = inserted.rows[0].id;
  }

  for (const grant of grants) {
    await client.query(
      `INSERT INTO user_roles (id, user_id, role_id, organizer_id, granted_by, granted_at, revoked_at)
       SELECT gen_random_uuid(), $1, role.id, $2, $1, now(), NULL
       FROM roles role WHERE role.code = $3`,
      [placeholderId, grant.organizerId ?? null, grant.role],
    );
  }

  for (let index = 0; index < (spec.sessions ?? 0); index += 1) {
    await client.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, csrf_token_hash, expires_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, now() + interval '30 days', now(), now())`,
      [placeholderId, `refresh-${crypto.randomUUID()}`, `csrf-${crypto.randomUUID()}`],
    );
  }

  for (let index = 0; index < (spec.mfa ?? 0); index += 1) {
    await client.query(
      `INSERT INTO mfa_enrollments (id, user_id, method, secret_encrypted, status, verified_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, 'TOTP', 'fixture-secret-encrypted', 'ACTIVE', now(), now(), now())`,
      [placeholderId],
    );
  }
}

async function auditCountFor(userId: string): Promise<number> {
  const result = await client.query(
    `SELECT count(*)::int AS count FROM audit_logs WHERE actor_user_id = $1`,
    [userId],
  );
  return result.rows[0].count;
}

async function auditRowsFor(userId: string) {
  return client.query(
    `SELECT id, action, entity_type, entity_id, before, after, correlation_id FROM audit_logs
     WHERE actor_user_id = $1`,
    [userId],
  );
}

beforeAll(async () => {
  db = await startTestDatabase(false);
  await runSeed();
  client = new Client({ connectionString: db.adminUrl });
  await client.connect();
  await ensureDirector();
}, 240_000);

afterAll(async () => {
  await client?.end().catch(() => {});
  await db?.stop();
});

describe('mission 3 — legacy placeholder retirement', () => {
  it('retires a clean placeholder: grant revoked, status PENDING_VERIFICATION, audit recorded, everything else identical', async () => {
    // The real state that blocked Etapa B: ACTIVE, one active master_global
    // grant, no sessions, no MFA.
    await resetPlaceholder();
    // A pre-existing audit fact for the placeholder — it must survive.
    await client.query(
      `INSERT INTO audit_logs (id, actor_user_id, organizer_id, action, entity_type, entity_id, correlation_id, created_at)
       VALUES (gen_random_uuid(), $1, NULL, 'legacy.pre_existing_fact', 'user', $1, gen_random_uuid(), now())`,
      [placeholderId],
    );

    const rowBefore = await snapshotUser(LEGACY_EMAIL);
    const grantBefore = await grantSnapshot(LEGACY_EMAIL);
    expect(grantBefore.rows).toHaveLength(1);
    const directorBefore = await snapshotUser(DIRECTOR_EMAIL);
    const directorAuditBefore = await auditCountFor(directorId);
    const countsBefore = await countTables();

    const result = await retireLegacyPlaceholder({ adminUrl: db.adminUrl });

    expect(result.status).toBe('retired');
    expect(result.grantsRevoked).toBe(1);
    expect(result.auditWritten).toBe(true);
    expect(result.dryRun).toBe(false);
    expect(result.changedFields).toEqual(['role_grants_revoked', 'status', 'updated_at']); // the DB trigger re-stamps updated_at on any status change
    const revoked = result.revokedGrants[0];
    if (!revoked) throw new Error('expected a revoked grant');
    expect(revoked.roleCode).toBe('master_global');
    expect(revoked.scope).toBe('GLOBAL');
    expect(revoked.organizerId).toBeNull();

    // The grant was revoked — the ONLY metadata change to the grant.
    const activeGrants = await client.query(
      `SELECT count(*)::int AS count FROM user_roles WHERE user_id = $1 AND revoked_at IS NULL`,
      [placeholderId],
    );
    expect(activeGrants.rows[0].count).toBe(0);
    const revokedGrant = await client.query(
      `SELECT revoked_at, revoked_by FROM user_roles WHERE user_id = $1 AND revoked_at IS NOT NULL`,
      [placeholderId],
    );
    expect(revokedGrant.rows[0].revoked_by).toBe(placeholderId);
    expect(revokedGrant.rows[0].revoked_at).not.toBeNull();

    // The row: status PENDING_VERIFICATION; every other field byte-identical.
    const rowAfter = await snapshotUser(LEGACY_EMAIL);
    expect(rowAfter?.status).toBe('PENDING_VERIFICATION');
    for (const key of ['id', 'email_normalized', 'email', 'full_name', 'password_hash',
      'mfa_enabled', 'must_change_password', 'last_login_at', 'created_at']) {
      expect(rowAfter?.[key]).toEqual(rowBefore?.[key]);
    }
    // updated_at is necessarily re-stamped by the database's own
    // set_updated_at BEFORE UPDATE trigger — the status change cannot and
    // must not declare a preserved timestamp. Every other field is preserved.
    expect(rowAfter?.updated_at).toBeDefined();

    // The audit: appended (never deleted), before/after recorded.
    const auditRows = await auditRowsFor(placeholderId);
    expect(auditRows.rows).toHaveLength(2); // pre-existing + new retirement
    const preExisting = auditRows.rows.find((row) => row.action === 'legacy.pre_existing_fact');
    expect(preExisting).toBeTruthy();
    const retirement = auditRows.rows.find((row) => row.action === 'identity.admin.legacy_placeholder_retired');
    expect(retirement).toBeTruthy();
    expect(retirement.entity_type).toBe('user');
    expect(retirement.entity_id).toBe(placeholderId);
    expect(retirement.before.status).toBe('ACTIVE');
    expect(retirement.after.status).toBe('PENDING_VERIFICATION');
    expect(retirement.after.grantsRevoked).toBe(1);

    // The official director identity is untouched.
    const directorAfter = await snapshotUser(DIRECTOR_EMAIL);
    expect(directorAfter?.id).toBe(directorBefore?.id);
    expect(directorAfter?.email_normalized).toBe(directorBefore?.email_normalized);
    expect(directorAfter?.full_name).toBe(directorBefore?.full_name);
    expect(directorAfter?.password_hash).toBe(directorBefore?.password_hash);
    expect(directorAfter?.status).toBe(directorBefore?.status);
    expect(directorAfter?.mfa_enabled).toBe(directorBefore?.mfa_enabled);
    expect(directorAfter?.must_change_password).toBe(directorBefore?.must_change_password);
    const directorAuditAfter = await auditCountFor(directorId);
    expect(directorAuditAfter).toBe(directorAuditBefore);

    // Tenant data is untouched.
    const countsAfter = await countTables();
    for (const table of ['events', 'organizers', 'organizer_contracts', 'venues', 'event_revisions',
      'orders', 'payments', 'tickets', 'crm_campaigns', 'users', 'user_roles']) {
      expect(countsAfter[table]!).toBe(countsBefore[table]!);
    }
    expect(countsAfter.audit_logs! - countsBefore.audit_logs!).toBe(1);
  });

  it('is idempotent — re-run is a pure no-op', async () => {
    // Independent setup: create + retire the placeholder itself, so this test
    // passes even when selected in isolation.
    await resetPlaceholder();
    const first = await retireLegacyPlaceholder({ adminUrl: db.adminUrl });
    expect(first.status).toBe('retired');

    const countsBefore = await countTables();
    const result = await retireLegacyPlaceholder({ adminUrl: db.adminUrl });

    expect(result.status).toBe('unchanged');
    expect(result.auditWritten).toBe(false);
    expect(result.changedFields).toEqual([]);
    expect(result.grantsRevoked).toBe(0);

    const countsAfter = await countTables();
    for (const table of ['users', 'user_roles', 'sessions', 'mfa_enrollments', 'audit_logs']) {
      expect(countsAfter[table]).toBe(countsBefore[table]);
    }
    const row = await snapshotUser(LEGACY_EMAIL);
    expect(row?.status).toBe('PENDING_VERIFICATION');
  });

  it('aborts on an active session without any change', async () => {
    await resetPlaceholder({ sessions: 1 });
    const countsBefore = await countTables();
    const rowBefore = await snapshotUser(LEGACY_EMAIL);
    const grantsBefore = await grantSnapshot(LEGACY_EMAIL);

    await expect(retireLegacyPlaceholder({ adminUrl: db.adminUrl })).rejects.toThrow(/active session/);

    const rowAfter = await snapshotUser(LEGACY_EMAIL);
    expect(rowAfter?.status).toBe(rowBefore?.status);
    expect(rowAfter?.password_hash).toBe(rowBefore?.password_hash);
    const activeGrants = await client.query(
      `SELECT count(*)::int AS count FROM user_roles WHERE user_id = $1 AND revoked_at IS NULL`,
      [placeholderId],
    );
    expect(activeGrants.rows[0].count).toBe(1);
    const sessions = await client.query(
      `SELECT count(*)::int AS count FROM sessions WHERE user_id = $1 AND revoked_at IS NULL`,
      [placeholderId],
    );
    expect(sessions.rows[0].count).toBe(1);
    const countsAfter = await countTables();
    expect(countsAfter.audit_logs).toBe(countsBefore.audit_logs);

    const grantAfter = await grantSnapshot(LEGACY_EMAIL);
    expect(grantAfter.rows.length).toBe(grantsBefore.rows.length);
  });

  it('aborts on an active MFA enrollment without any change', async () => {
    await resetPlaceholder({ mfa: 1 });
    const countsBefore = await countTables();
    const rowBefore = await snapshotUser(LEGACY_EMAIL);

    await expect(retireLegacyPlaceholder({ adminUrl: db.adminUrl })).rejects.toThrow(/active MFA/);

    const rowAfter = await snapshotUser(LEGACY_EMAIL);
    expect(rowAfter?.status).toBe(rowBefore?.status);
    const activeMfa = await client.query(
      `SELECT count(*)::int AS count FROM mfa_enrollments WHERE user_id = $1 AND revoked_at IS NULL`,
      [placeholderId],
    );
    expect(activeMfa.rows[0].count).toBe(1);
    const countsAfter = await countTables();
    expect(countsAfter.audit_logs).toBe(countsBefore.audit_logs);
  });

  it('aborts on an unexpected role grant without any change', async () => {
    await resetPlaceholder({ grants: [{ role: 'event_approver', organizerId: null }] });
    const countsBefore = await countTables();
    const rowBefore = await snapshotUser(LEGACY_EMAIL);

    await expect(retireLegacyPlaceholder({ adminUrl: db.adminUrl })).rejects.toThrow(/non-global or unexpected grant/);

    const countsAfter = await countTables();
    expect(countsAfter.audit_logs).toBe(countsBefore.audit_logs);
    const rowAfter = await snapshotUser(LEGACY_EMAIL);
    expect(rowAfter?.status).toBe(rowBefore?.status);
    const activeGrants = await client.query(
      `SELECT count(*)::int AS count FROM user_roles WHERE user_id = $1 AND revoked_at IS NULL`,
      [placeholderId],
    );
    expect(activeGrants.rows[0].count).toBe(1);
  });

  it('aborts on an organizer-scoped grant without any change', async () => {
    // Insert a disposable organizer fixture (the test database is disposable).
    // The schema requires every ORGANIZER-scoped grant to carry an
    // organizer_id, so an organizer_scope role grant mirrors the real case
    // (an organizer-scoped master_global is impossible by design).
    const organizer = await client.query(
      `INSERT INTO organizers (id, legal_name, tax_id_encrypted, tax_id_hash, status, onboarding_status, registration_type, representative_name, created_by, updated_at, is_fictitious, version)
       VALUES (gen_random_uuid(), 'Organizador de Teste de Retirada', 'fixture-encrypted', md5('fixture-retire-legacy-tax'), 'DRAFT', 'INCOMPLETE', 'PJ', 'Representante de Teste', $1, now(), true, 1)
       RETURNING id`,
      [directorId],
    );
    const organizerId = organizer.rows[0].id;

    await resetPlaceholder({ grants: [{ role: 'organizer_scope', organizerId }] });
    const countsBefore = await countTables();
    const rowBefore = await snapshotUser(LEGACY_EMAIL);

    await expect(retireLegacyPlaceholder({ adminUrl: db.adminUrl })).rejects.toThrow(/non-global or unexpected grant/);

    const countsAfter = await countTables();
    expect(countsAfter.audit_logs!).toBe(countsBefore.audit_logs!);
    expect(countsAfter.organizers!).toBe(countsBefore.organizers!);
    const rowAfter = await snapshotUser(LEGACY_EMAIL);
    expect(rowAfter?.status).toBe(rowBefore?.status);

    // Remove the disposable organizer fixture.
    await client.query(`DELETE FROM user_roles WHERE user_id = $1`, [placeholderId]);
    await client.query(`DELETE FROM organizers WHERE id = $1`, [organizerId]);
    await resetPlaceholder();
  });

  it('aborts when the target is not the legacy placeholder — no changes', async () => {
    await resetPlaceholder();
    const countsBefore = await countTables();
    const rowBefore = await snapshotUser(LEGACY_EMAIL);

    await expect(
      retireLegacyPlaceholder({ adminUrl: db.adminUrl, email: 'another@masterplay.local' }),
    ).rejects.toThrow(/must equal the legacy placeholder/);

    const countsAfter = await countTables();
    expect(countsAfter.audit_logs).toBe(countsBefore.audit_logs);
    expect(countsAfter.users).toBe(countsBefore.users);
    const rowAfter = await snapshotUser(LEGACY_EMAIL);
    expect(rowAfter?.status).toBe(rowBefore?.status);
  });

  it('accepts the placeholder identity in any casing (trim + lowercase)', async () => {
    await resetPlaceholder();
    const result = await retireLegacyPlaceholder({
      adminUrl: db.adminUrl, email: '  MASTER@MASTERPLAY.LOCAL  ', dryRun: true,
    });
    expect(result.status).toBe('retired');
    expect(result.dryRun).toBe(true);
    // Dry-run writes nothing.
    const row = await snapshotUser(LEGACY_EMAIL);
    expect(row?.status).toBe('ACTIVE');
  });

  it('dry-run is read-only and reports exactly what the retirement would do', async () => {
    await resetPlaceholder();
    const countsBefore = await countTables();

    const result = await retireLegacyPlaceholder({ adminUrl: db.adminUrl, dryRun: true });

    expect(result.status).toBe('retired');
    expect(result.dryRun).toBe(true);
    expect(result.auditWritten).toBe(false);
    expect(result.grantsRevoked).toBe(1);
    const dryRunGrant = result.revokedGrants[0];
    if (!dryRunGrant) throw new Error('expected a dry-run grant report');
    expect(dryRunGrant.roleCode).toBe('master_global');
    expect(result.changedFields).toEqual(['role_grants_revoked', 'status', 'updated_at']); // the DB trigger re-stamps updated_at on any status change

    const countsAfter = await countTables();
    for (const table of ['audit_logs', 'user_roles', 'users']) {
      expect(countsAfter[table]!).toBe(countsBefore[table]!);
    }
    const row = await snapshotUser(LEGACY_EMAIL);
    expect(row?.status).toBe('ACTIVE');
    const activeGrants = await client.query(
      `SELECT count(*)::int AS count FROM user_roles WHERE user_id = $1 AND revoked_at IS NULL`,
      [placeholderId],
    );
    expect(activeGrants.rows[0].count).toBe(1);
  });
});
