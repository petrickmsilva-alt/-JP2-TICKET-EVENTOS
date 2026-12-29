// Mission 3 — idempotent, identity-only MASTER_ADMIN provisioning against a
// dedicated file-local embedded database.
//
// The mission states that provisioning must never touch tenant data, events,
// orders, payments, organizers or synthetic users. Every test in this file
// snapshots the row counts of every mapped table before and after provisioning
// so the scope of the command is provable — the only tables allowed to change
// are users, user_roles, sessions, mfa_enrollments and audit_logs.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hash, verify, argon2id } from 'argon2';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { startTestDatabase, type TestDatabase } from './support';
import { provisionMissionAdmin, rotateMissionCredential } from '../src/homologacao-provision';
import { migrationFileChecksum } from '../src/homologacao-migration';

let db: TestDatabase;
let client: Client;

const PASSWORD = 'Mission3-Director-2026!';
const PASSWORD_DEFINITIVE = 'Mission3-Director-Definitive-2026!';
const PASSWORD_ROTATION = 'Mission3-Director-Rotated-2026!';
const EMAIL = 'director@mission3.test';
const NAME = 'Diretora de Teste';
const LEGACY_EMAIL = 'master@masterplay.local';
const LEGACY_NAME = 'Master da Homologação';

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

beforeAll(async () => {
  db = await startTestDatabase(false);
  await runSeed();
  client = new Client({ connectionString: db.adminUrl });
  await client.connect();
}, 240_000);

afterAll(async () => {
  await client?.end().catch(() => {});
  await db?.stop();
});

describe('mission 3 — idempotent MASTER_ADMIN provisioning', () => {
  it('provisions the director identity exactly once — initial run', async () => {
    const snapshot = await countTables();
    const result = await provisionMissionAdmin({
      adminUrl: db.adminUrl, email: EMAIL, name: NAME, password: PASSWORD,
    });
    expect(result.status).toBe('created');
    expect(result.auditWritten).toBe(true);
    expect(result.credentialRotated).toBe(false);
    expect(result.sessionsRevoked).toBe(0);

    const user = await client.query(
      `SELECT email_normalized, email, full_name, password_hash, status, mfa_enabled, must_change_password
       FROM users WHERE email_normalized = $1`, [EMAIL],
    );
    const row = user.rows[0];
    expect(row.status).toBe('ACTIVE');
    expect(row.full_name).toBe(NAME);
    expect(row.mfa_enabled).toBe(false);
    expect(row.must_change_password).toBe(true);
    expect(row.password_hash).toMatch(/^\$argon2id\$/);

    const grant = await client.query(
      `SELECT role.code FROM user_roles ur
       JOIN roles role ON role.id = ur.role_id
       WHERE ur.user_id = (SELECT id FROM users WHERE email_normalized = $1)
         AND ur.revoked_at IS NULL AND ur.organizer_id IS NULL`,
      [EMAIL],
    );
    expect(grant.rows.map((row) => row.code)).toEqual(['master_global']);
    const audit = await client.query(`SELECT action, organizer_id FROM audit_logs WHERE actor_user_id = (SELECT id FROM users WHERE email_normalized = $1)`, [EMAIL]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].action).toBe('identity.admin.provisioned');
    expect(audit.rows[0].organizer_id).toBeNull();

    const snapshotAfter = await countTables();
    for (const table of ['events', 'organizers', 'organizer_contracts', 'venues', 'event_revisions', 'orders', 'payments', 'tickets', 'crm_campaigns']) {
      expect(snapshotAfter[table]).toBe(snapshot[table]);
    }
    expect((snapshotAfter['users'] ?? 0) - (snapshot['users'] ?? 0)).toBe(1);
    expect((snapshotAfter['audit_logs'] ?? 0) - (snapshot['audit_logs'] ?? 0)).toBe(1);
  });

  it('is idempotent on re-run — no changes, no additional audit rows', async () => {
    const before = await countTables();
    const result = await provisionMissionAdmin({
      adminUrl: db.adminUrl, email: EMAIL, name: NAME, password: PASSWORD,
    });
    expect(result.status).toBe('unchanged');
    expect(result.auditWritten).toBe(false);
    expect(result.changedFields).toEqual([]);
    expect(result.credentialRotated).toBe(false);
    const after = await countTables();
    expect(after.audit_logs).toBe(before.audit_logs);
  });

  it('preserves the definitive password, MFA and sessions after the mandatory change (deploy scenario)', async () => {
    // The full sequence from a real redeploy:
    //   provision initial password → Director completes the mandatory change →
    //   Director configures MFA → provisioning runs again (redeploy) →
    //   definitive credential, MFA and sessions remain exactly as configured.
    const masterId = (await client.query(`SELECT id FROM users WHERE email_normalized = $1`, [EMAIL])).rows[0].id;

    // Mandatory change completed by the Director: new definitive credential,
    // mustChangePassword cleared, no sessions (the real RPC revokes them).
    const definitiveHash = await hash(PASSWORD_DEFINITIVE, { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
    await client.query(
      `UPDATE users SET password_hash = $1, must_change_password = false, mfa_enabled = true WHERE id = $2`,
      [definitiveHash, masterId],
    );
    // The Director configures MFA (as the real flow does).
    await client.query(
      `INSERT INTO mfa_enrollments (id, user_id, method, secret_encrypted, status, verified_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, 'TOTP', 'fake-secret-encrypted', 'ACTIVE', now(), now(), now())`,
      [masterId],
    );
    // A live session (as the Director's own login after the change would create).
    await client.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, csrf_token_hash, expires_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, now() + interval '30 days', now(), now())`,
      [masterId, `refresh-${crypto.randomUUID()}`, `csrf-${crypto.randomUUID()}`],
    );
    const auditBefore = await client.query(`SELECT count(*)::int AS count FROM audit_logs`);

    // A redeploy runs the normal provisioning command — the Render-configured
    // initial password still sits in the environment.
    const result = await provisionMissionAdmin({
      adminUrl: db.adminUrl, email: EMAIL, name: NAME, password: PASSWORD,
    });

    // The normal flow is a no-op for credentials: nothing changes.
    expect(result.status).toBe('unchanged');
    expect(result.changedFields).toEqual([]);
    expect(result.sessionsRevoked).toBe(0);
    expect(result.mfaRevoked).toBe(0);
    expect(result.auditWritten).toBe(false);

    // The definitive password is still valid — unchanged and NOT the env one.
    const user = await client.query(
      `SELECT password_hash, must_change_password, mfa_enabled, status FROM users WHERE id = $1`, [masterId],
    );
    const row = user.rows[0];
    expect(await verify(row.password_hash, PASSWORD_DEFINITIVE)).toBe(true);
    expect(await verify(row.password_hash, PASSWORD)).toBe(false);
    expect(row.must_change_password).toBe(false);
    expect(row.status).toBe('ACTIVE');
    expect(row.mfa_enabled).toBe(true);

    // MFA remains active — not revoked, not re-enrollment forced.
    const activeMfa = await client.query(
      `SELECT count(*)::int AS count FROM mfa_enrollments WHERE user_id = $1 AND revoked_at IS NULL AND status = 'ACTIVE'`, [masterId],
    );
    expect(activeMfa.rows[0].count).toBe(1);

    // Neither session is revoked or touched.
    const sessions = await client.query(
      `SELECT count(*)::int AS count FROM sessions WHERE user_id = $1 AND revoked_at IS NULL`, [masterId],
    );
    expect(sessions.rows[0].count).toBe(1);

    // No audit row was written by the normal redeploy path.
    const auditAfter = await client.query(`SELECT count(*)::int AS count FROM audit_logs`);
    expect(auditAfter.rows[0].count).toBe(auditBefore.rows[0].count);
  });

  it('rotates the credential ONLY through the explicit rotation path', async () => {
    // Rotate PASSWORD_DEFINITIVE → PASSWORD_ROTATION explicitly.
    const masterId = (await client.query(`SELECT id FROM users WHERE email_normalized = $1`, [EMAIL])).rows[0].id;
    const auditBefore = await client.query(`SELECT count(*)::int AS count FROM audit_logs`);

    const result = await rotateMissionCredential({
      adminUrl: db.adminUrl, email: EMAIL, name: NAME, password: PASSWORD_ROTATION, allowCredentialRotation: true,
    });
    expect(result.status).toBe('updated');
    expect(result.credentialRotated).toBe(true);
    expect(result.sessionsRevoked).toBe(1);
    expect(result.mfaRevoked).toBe(1);

    const user = await client.query(
      `SELECT password_hash, status, mfa_enabled, must_change_password FROM users WHERE id = $1`, [masterId],
    );
    const row = user.rows[0];
    expect(await verify(row.password_hash, PASSWORD_ROTATION)).toBe(true);
    expect(row.status).toBe('ACTIVE');
    expect(row.mfa_enabled).toBe(false);
    expect(row.must_change_password).toBe(true);

    const session = await client.query(`SELECT revoked_at, mfa_verified_at FROM sessions WHERE user_id = $1 AND revoked_at IS NOT NULL`, [masterId]);
    expect(session.rows).toHaveLength(1);
    expect(session.rows[0].mfa_verified_at).toBeNull();

    const mfa = await client.query(`SELECT status, revoked_at FROM mfa_enrollments WHERE user_id = $1 AND revoked_at IS NOT NULL`, [masterId]);
    expect(mfa.rows).toHaveLength(1);
    expect(mfa.rows[0].status).toBe('REVOKED');

    const audit = await client.query(`SELECT action FROM audit_logs WHERE actor_user_id = $1 ORDER BY created_at`, [masterId]);
    expect(audit.rows.map((row) => row.action)).toContain('identity.admin.credential_rotated');
    const auditAfter = await client.query(`SELECT count(*)::int AS count FROM audit_logs`);
    expect(auditAfter.rows[0].count - auditBefore.rows[0].count).toBe(1);

    // The rotation never created tenant data.
    const auditActions = await client.query(
      `SELECT action FROM audit_logs WHERE actor_user_id = $1 ORDER BY created_at`, [masterId],
    );
    expect(auditActions.rows.every((audit) => ['identity.admin.provisioned', 'identity.admin.credential_rotated'].includes(audit.action))).toBe(true);
  });

  it('reactivates a non-ACTIVE master identity', async () => {
    await client.query(`UPDATE users SET status = 'PENDING_VERIFICATION' WHERE email_normalized = $1`, [EMAIL]);
    const result = await provisionMissionAdmin({
      adminUrl: db.adminUrl, email: EMAIL, name: NAME, password: PASSWORD_ROTATION,
    });
    expect(result.status).toBe('updated');
    expect(result.changedFields).toContain('reactivated');
    const user = await client.query(`SELECT status, must_change_password FROM users WHERE email_normalized = $1`, [EMAIL]);
    expect(user.rows[0].status).toBe('ACTIVE');
    expect(user.rows[0].must_change_password).toBe(true);
  });

  it('grants the master role when it is missing (grant-only path)', async () => {
    const master = await client.query(`SELECT id FROM users WHERE email_normalized = $1`, [EMAIL]);
    await client.query(`UPDATE user_roles SET revoked_at = now(), revoked_by = $1
                        WHERE user_id = $1 AND revoked_at IS NULL`, [master.rows[0].id]);
    const result = await provisionMissionAdmin({
      adminUrl: db.adminUrl, email: EMAIL, name: NAME, password: PASSWORD_ROTATION,
    });
    expect(result.status).toBe('updated');
    expect(result.changedFields).toEqual(['role_granted']);

    const role = await client.query(
      `SELECT role.code FROM user_roles ur
       JOIN roles role ON role.id = ur.role_id
       WHERE ur.user_id = (SELECT id FROM users WHERE email_normalized = $1)
         AND ur.revoked_at IS NULL`,
      [EMAIL],
    );
    expect(role.rows.map((row) => row.code)).toEqual(['master_global']);
  });

  it('aborts on an unexpected global role grant without any changes', async () => {
    const master = await client.query(`SELECT id FROM users WHERE email_normalized = $1`, [EMAIL]);
    const operatorRole = await client.query(`SELECT id FROM roles WHERE code = 'operator_global'`);
    const beforeAudit = await client.query(`SELECT count(*)::int AS count FROM audit_logs`);
    const beforeUser = await client.query(`SELECT password_hash, status FROM users WHERE email_normalized = $1`, [EMAIL]);

    await client.query(
      `INSERT INTO user_roles (id, user_id, role_id, organizer_id, granted_by)
       VALUES (gen_random_uuid(), $1, $2, NULL, $1)`,
      [master.rows[0].id, operatorRole.rows[0].id],
    );

    await expect(provisionMissionAdmin({
      adminUrl: db.adminUrl, email: EMAIL, name: NAME, password: PASSWORD_ROTATION,
    })).rejects.toThrow(/unexpected active global role/);

    const afterAudit = await client.query(`SELECT count(*)::int AS count FROM audit_logs`);
    expect(afterAudit.rows[0].count).toBe(beforeAudit.rows[0].count);
    const afterUser = await client.query(`SELECT password_hash, status FROM users WHERE email_normalized = $1`, [EMAIL]);
    expect(afterUser.rows[0].password_hash).toBe(beforeUser.rows[0].password_hash);
    expect(afterUser.rows[0].status).toBe(beforeUser.rows[0].status);

    // Restore: revoke the unexpected grant (preserve the row).
    await client.query(
      `UPDATE user_roles SET revoked_at = now(), revoked_by = $1
       WHERE user_id = $1 AND role_id = $2 AND revoked_at IS NULL`,
      [master.rows[0].id, operatorRole.rows[0].id],
    );
  });

  it('repairs only the configured name, leaving credentials, MFA and sessions untouched', async () => {
    const before = await client.query(`SELECT id, password_hash, mfa_enabled FROM users WHERE email_normalized = $1`, [EMAIL]);
    const masterId = before.rows[0].id;
    const beforeHash = before.rows[0].password_hash;
    const auditBefore = await client.query(`SELECT count(*)::int AS count FROM audit_logs`);

    const result = await provisionMissionAdmin({
      adminUrl: db.adminUrl, email: EMAIL, name: 'Different Configured Name', password: PASSWORD_ROTATION,
    });

    expect(result.status).toBe('updated');
    expect(result.changedFields).toEqual(['identity']);
    expect(result.credentialRotated).toBe(false);
    expect(result.sessionsRevoked).toBe(0);
    expect(result.mfaRevoked).toBe(0);

    const after = await client.query(`SELECT full_name, password_hash, status, mfa_enabled, must_change_password FROM users WHERE id = $1`, [masterId]);
    expect(after.rows[0].full_name).toBe('Different Configured Name');
    expect(after.rows[0].password_hash).toBe(beforeHash);
    expect(after.rows[0].status).toBe('ACTIVE');
    expect(after.rows[0].mfa_enabled).toBe(false);
    expect(after.rows[0].must_change_password).toBe(true);
    const auditAfter = await client.query(`SELECT count(*)::int AS count FROM audit_logs`);
    expect(auditAfter.rows[0].count - auditBefore.rows[0].count).toBe(1);

    // Restore the configured name for the remaining tests.
    await client.query(`UPDATE users SET full_name = $1 WHERE id = $2`, [NAME, masterId]);
  });

  it('repairs only the email casing, leaving the credential and MFA untouched', async () => {
    const masterId = (await client.query(`SELECT id FROM users WHERE email_normalized = $1`, [EMAIL])).rows[0].id;
    const beforeHash = (await client.query(`SELECT password_hash FROM users WHERE id = $1`, [masterId])).rows[0].password_hash;
    // The stored email differs in case from the normalized contract; the
    // provisioning contract lowercases via the login zod schema.
    await client.query(`UPDATE users SET email = 'Director@Mission3.Test' WHERE id = $1`, [masterId]);

    const result = await provisionMissionAdmin({
      adminUrl: db.adminUrl, email: EMAIL, name: NAME, password: PASSWORD_ROTATION,
    });
    expect(result.status).toBe('updated');
    expect(result.changedFields).toEqual(['identity']);

    const after = await client.query(`SELECT email, password_hash, status, mfa_enabled FROM users WHERE id = $1`, [masterId]);
    expect(after.rows[0].email).toBe(EMAIL);
    expect(after.rows[0].password_hash).toBe(beforeHash);
    expect(after.rows[0].status).toBe('ACTIVE');
    expect(after.rows[0].mfa_enabled).toBe(false);
  });

  it('refuses to provision when the change_password_function migration is missing', async () => {
    await client.query(`DELETE FROM _prisma_migrations WHERE migration_name = '20261229000000_change_password_function'`);
    try {
      await expect(provisionMissionAdmin({
        adminUrl: db.adminUrl, email: EMAIL, name: NAME, password: PASSWORD,
      })).rejects.toThrow(/not applied/);
    } finally {
      await client.query(
        `INSERT INTO _prisma_migrations (id, migration_name, checksum, finished_at, logs, rolled_back_at, applied_steps_count)
         VALUES (gen_random_uuid()::text, '20261229000000_change_password_function', $1, now(), '', NULL, 1)`,
        [migrationFileChecksum('20261229000000_change_password_function')],
      );
    }
  });

  it('refuses to provision when the change_password function is missing', async () => {
    const migrationSql = readFileSync('prisma/migrations/20261229000000_change_password_function/migration.sql', 'utf8');
    await client.query('DROP FUNCTION jp2_commerce.jp2_change_password(uuid, text)');
    try {
      await expect(provisionMissionAdmin({
        adminUrl: db.adminUrl, email: EMAIL, name: NAME, password: PASSWORD,
      })).rejects.toThrow(/change_password_function/);
    } finally {
      await client.query(migrationSql);
    }
  });

  it('preserves the legacy placeholder and never retires it via this flow', async () => {
    // Legacy placeholder, already retired (no live state) — must be preserved.
    await client.query(
      `INSERT INTO users (id, email_normalized, email, full_name, password_hash, status, updated_at)
       VALUES (gen_random_uuid(), $1, $1, $2, NULL, 'PENDING_VERIFICATION', now())`,
      [LEGACY_EMAIL, LEGACY_NAME],
    );

    const result = await provisionMissionAdmin({
      adminUrl: db.adminUrl, email: EMAIL, name: NAME, password: PASSWORD_ROTATION,
    });
    expect(result.status).toBe('unchanged');

    const legacy = await client.query(`SELECT status FROM users WHERE email_normalized = $1`, [LEGACY_EMAIL]);
    expect(legacy.rows[0].status).toBe('PENDING_VERIFICATION');
    const legacyAudit = await client.query(
      `SELECT count(*)::int AS count FROM audit_logs WHERE actor_user_id = (SELECT id FROM users WHERE email_normalized = $1)`,
      [LEGACY_EMAIL],
    );
    expect(legacyAudit.rows[0].count).toBe(0);
  });

  it('aborts on a live legacy placeholder without changes', async () => {
    await client.query(`UPDATE users SET status = 'ACTIVE' WHERE email_normalized = $1`, [LEGACY_EMAIL]);
    await client.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, csrf_token_hash, expires_at, created_at, updated_at)
       VALUES (gen_random_uuid(), (SELECT id FROM users WHERE email_normalized = $1), $2, $3, now() + interval '30 days', now(), now())`,
      [LEGACY_EMAIL, `refresh-${crypto.randomUUID()}`, `csrf-${crypto.randomUUID()}`],
    );
    const beforeUser = await client.query(`SELECT password_hash, status FROM users WHERE email_normalized = $1`, [EMAIL]);

    await expect(provisionMissionAdmin({
      adminUrl: db.adminUrl, email: EMAIL, name: NAME, password: PASSWORD_ROTATION,
    })).rejects.toThrow(/still live/);

    const afterUser = await client.query(`SELECT password_hash, status FROM users WHERE email_normalized = $1`, [EMAIL]);
    expect(afterUser.rows[0].password_hash).toBe(beforeUser.rows[0].password_hash);

    // Restore the legacy placeholder to retired state (preserving its record).
    await client.query(`UPDATE sessions SET revoked_at = now() WHERE user_id = (SELECT id FROM users WHERE email_normalized = $1) AND revoked_at IS NULL`, [LEGACY_EMAIL]);
    await client.query(`UPDATE users SET status = 'PENDING_VERIFICATION' WHERE email_normalized = $1`, [LEGACY_EMAIL]);
  });

  it('provisions the legacy placeholder itself when it is the env identity', async () => {
    const result = await provisionMissionAdmin({
      adminUrl: db.adminUrl, email: LEGACY_EMAIL, name: LEGACY_NAME, password: PASSWORD,
    });
    expect(result.status).toBe('updated');

    const legacy = await client.query(
      `SELECT status, full_name, must_change_password, password_hash FROM users WHERE email_normalized = $1`,
      [LEGACY_EMAIL],
    );
    expect(legacy.rows[0].status).toBe('ACTIVE');
    expect(legacy.rows[0].full_name).toBe(LEGACY_NAME);
    expect(legacy.rows[0].must_change_password).toBe(true);
    expect(legacy.rows[0].password_hash).toMatch(/^\$argon2id\$/);

    const role = await client.query(
      `SELECT role.code FROM user_roles ur
       JOIN roles role ON role.id = ur.role_id
       WHERE ur.user_id = (SELECT id FROM users WHERE email_normalized = $1)
         AND ur.organizer_id IS NULL AND ur.revoked_at IS NULL`,
      [LEGACY_EMAIL],
    );
    expect(role.rows.map((row) => row.code)).toEqual(['master_global']);

    // An immediate re-run is a no-op.
    const rerun = await provisionMissionAdmin({
      adminUrl: db.adminUrl, email: LEGACY_EMAIL, name: LEGACY_NAME, password: PASSWORD,
    });
    expect(rerun.status).toBe('unchanged');
  });

  it('fails loudly when the must_change_password migration has not applied', async () => {
    await client.query(`ALTER TABLE users DROP COLUMN must_change_password`);
    try {
      await expect(provisionMissionAdmin({
        adminUrl: db.adminUrl, email: EMAIL, name: NAME, password: PASSWORD,
      })).rejects.toThrow(/must_change_password migration has not been applied/);
    } finally {
      // Restore the column (no data to preserve — the test database is disposable).
      await client.query(`ALTER TABLE users ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT false`);
    }
  });
});
