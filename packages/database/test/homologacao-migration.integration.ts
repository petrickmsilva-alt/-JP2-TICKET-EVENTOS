// Mission 3 — migration compatibility flow against the simulated existing
// JP2 database: 17 applied migrations, 5 pending, official history, no real
// data (the file-local embedded database is disposable; nothing is ever
// persisted to the real Neon database by this test). The four pending
// migrations are the team invite runtime hardening pair and the two
// recovery/session-authentication migrations:
// 20261229100000_team_invites, 20261229110000_team_invites_runtime_grants,
// 20261231000000_session_authenticated_team_functions,
// 20261231000100_password_recovery_tokens and
// 20261231000200_mfa_step_consumption.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { Client } from 'pg';
import { startTestDatabase, type TestDatabase } from './support';
import {
  analyzeMigrationState,
  checkSchemaAgainstInventory,
  migrationFileChecksum,
  readMigrationHistory,
  readSchemaObjects,
  runControlledMigration,
  validatePendingImpact,
  verifyAlreadyCurrent,
  verifyAppliedMigrations,
} from '../src/homologacao-migration';
import { loadSchemaInventory } from '../src/schema-inventory';
import { readFileSync } from 'node:fs';

const PENDING = [
  '20261229100000_team_invites',
  '20261229110000_team_invites_runtime_grants',
  '20261231000000_session_authenticated_team_functions',
  '20261231000100_password_recovery_tokens',
  '20261231000200_mfa_step_consumption',
] as const;

let db: TestDatabase;
let client: Client;

beforeAll(async () => {
  db = await startTestDatabase(false);
  client = new Client({ connectionString: db.adminUrl });
  await client.connect();
  // Simulate the mission state: the schema from the first 17 migrations and
  // the corresponding history; the five pending effects are absent.
  // The team_invites table, the SECURITY DEFINER functions, the two
  // lifecycle statuses (SUSPENDED/REVOKED) and the runtime/definer grants all
  // disappear before the controlled flow runs — including the session-
  // authentication replacement migration, whose helper and re-created team
  // functions must be gone as well. The password recovery migration's artifacts
  // (table + function) are dropped for the same reason: the simulated state
  // has only the official history up to 20261231000100, with all four pending.
  await client.query('DROP TABLE team_invites');
  await client.query('DROP FUNCTION jp2_commerce.jp2_recover_password(text, text, uuid)');
  await client.query('DROP FUNCTION jp2_commerce.jp2_recovery_validate(text, uuid)');
  await client.query('DROP FUNCTION jp2_commerce.jp2_recovery_issue(uuid, bigint, text, timestamp with time zone)');
  await client.query('DROP TABLE recovery_mfa_proofs');
  await client.query('DROP TABLE password_recovery_tokens');
  await client.query('ALTER TABLE users DROP CONSTRAINT users_status_check');
  await client.query("ALTER TABLE users ADD CONSTRAINT users_status_check CHECK (\"status\" IN ('PENDING_VERIFICATION', 'ACTIVE', 'BLOCKED'))");
  await client.query('REVOKE UPDATE (status) ON users FROM jp2_commerce_definer');
  await client.query('REVOKE UPDATE (password_hash, must_change_password) ON users FROM jp2_commerce_definer');
  await client.query('REVOKE UPDATE (revoked_at, revoked_by) ON user_roles FROM jp2_commerce_definer');
  // Fresh DB already carries the full official migration chain; the new
  // migration's artifacts are dropped to reconstruct the pre-state (the old
  // RLS-identity functions were dropped by the new migration itself, so only
  // the replacement functions and the helper are removed here). The MFA step
  // consumption migration removes the runtime's broad table-level UPDATE on
  // mfa_enrollments and pins the step consumption in a narrow SECURITY
  // DEFINER function: the fixture drops the function again, re-grants the
  // broad UPDATE to the runtime role and drops the definer's explicit SELECT/
  // UPDATE grants (the definer then retains only runtime inheritance, exactly
  // the pre-migration state).
  await client.query('DROP FUNCTION jp2_commerce.jp2_consume_mfa_step(uuid, bigint, text)');
  await client.query('GRANT UPDATE ON "mfa_enrollments" TO jp2_runtime');
  await client.query('REVOKE UPDATE (status, revoked_at, updated_at) ON "mfa_enrollments" FROM jp2_runtime');
  await client.query('REVOKE SELECT, UPDATE ON "mfa_enrollments" FROM jp2_commerce_definer');
  // Fresh DB already carries the full official migration chain; the new
  // migration's artifacts are dropped to reconstruct the pre-state (the old
  // RLS-identity functions were dropped by the new migration itself, so only
  // the replacement functions and the helper are removed here).
  await client.query('DROP FUNCTION jp2_commerce.jp2_require_session(text)');
  await client.query('DROP FUNCTION jp2_commerce.jp2_register_team_member(uuid, text, text, text)');
  await client.query('DROP FUNCTION jp2_commerce.jp2_team_member_suspend(text, uuid)');
  await client.query('DROP FUNCTION jp2_commerce.jp2_team_member_restore(text, uuid)');
  await client.query('DROP FUNCTION jp2_commerce.jp2_team_member_revoke(text, uuid)');
  await client.query('DROP FUNCTION jp2_commerce.jp2_team_member_change_profile(text, uuid, text)');
  await client.query('DROP FUNCTION jp2_commerce.jp2_create_team_invite(text, text, text, text, timestamp with time zone)');
  await client.query('DROP FUNCTION jp2_commerce.jp2_revoke_team_invite(text, uuid)');
  await client.query(`DELETE FROM _prisma_migrations WHERE migration_name = ANY($1)`, [PENDING]);
}, 180_000);

afterAll(async () => {
  await client?.end().catch(() => {});
  await db?.stop();
});

describe('mission 3 — controlled migration of the existing JP2 database', () => {
  it('classifies the simulated database as pending_compatible', async () => {
    const verdict = await analyzeMigrationState(client);
    expect(verdict.kind).toBe('pending_compatible');
    if (verdict.kind !== 'pending_compatible') throw new Error('unreachable');
    expect(verdict.pending).toEqual([...PENDING]);
    expect(verdict.applied).toHaveLength(17);
  });

  it('validates the pre-state impact (both effects absent)', async () => {
    await expect(validatePendingImpact(client, [...PENDING])).resolves.toBeUndefined();
  });

  it('rejects a partial grant already present in the pre-state', async () => {
    // The migration declares exactly the definer's narrow privilege on the
    // users.status column; if that grant is already in place the pre-state
    // is broken, however small the leak is — the migration must not proceed.
    await client.query('GRANT UPDATE ("status") ON users TO jp2_commerce_definer');
    try {
      await expect(validatePendingImpact(client, [...PENDING])).rejects.toThrow(/already present/);
    } finally {
      await client.query('REVOKE UPDATE ("status") ON users FROM jp2_commerce_definer');
    }
  });

  it('applies only the pending migrations and verifies the effects', async () => {
    const report = await runControlledMigration({ adminUrl: db.adminUrl });
    expect(report.status).toBe('applied');
    expect(report.pending).toEqual([...PENDING]);
    expect(report.applied).toHaveLength(22);

    // The team_invites table exists with the expected constraint.
    const table = await client.query(
      `SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = 'team_invites'`,
    );
    expect(table.rows).toHaveLength(1);

    // The status check permits the two lifecycle statuses again.
    const clause = await client.query(
      `SELECT pg_get_constraintdef(c.oid) AS check_clause
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE n.nspname = 'public' AND t.relname = 'users' AND c.conname = 'users_status_check'`,
    );
    expect(clause.rows[0].check_clause).toContain('SUSPENDED');
    expect(clause.rows[0].check_clause).toContain('REVOKED');

    // The five SECURITY DEFINER functions are present, owned by the definer,
    // search-path pinned, PUBLIC revoked, EXECUTE granted to jp2_runtime.
    const functions = await client.query(
      `SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS identity, p.prosecdef, pg_get_userbyid(p.proowner) AS owner
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'jp2_commerce' AND (p.proname = 'jp2_register_team_member' OR p.proname LIKE 'jp2_team_member_%' OR p.proname LIKE 'jp2_create_team_invite' OR p.proname LIKE 'jp2_revoke_team_invite')`,
    );
    expect(functions.rows.map((row) => row.proname).sort()).toEqual([
      'jp2_create_team_invite',
      'jp2_register_team_member',
      'jp2_revoke_team_invite',
      'jp2_team_member_change_profile',
      'jp2_team_member_restore',
      'jp2_team_member_revoke',
      'jp2_team_member_suspend',
    ]);
    for (const row of functions.rows) {
      expect(row.prosecdef).toBe(true);
      expect(row.owner).toBe('jp2_commerce_definer');
    }

    // The runtime grants are present — SELECT only: invite writes never go
    // through the runtime role.
    const runtimeGrants = await client.query(
      `SELECT has_table_privilege('jp2_runtime', 'public.team_invites', 'SELECT') AS select_grant,
              has_table_privilege('jp2_runtime', 'public.team_invites', 'INSERT') AS insert_grant,
              has_table_privilege('jp2_runtime', 'public.team_invites', 'UPDATE') AS update_grant`,
    );
    expect(runtimeGrants.rows[0].select_grant).toBe(true);
    expect(runtimeGrants.rows[0].insert_grant).toBe(false);
    expect(runtimeGrants.rows[0].update_grant).toBe(false);

    // The definer role holds the privileges its SECURITY DEFINER functions
    // need to read and write team_invites — it is never a runtime account.
    const definerInviteGrants = await client.query(
      `SELECT has_table_privilege('jp2_commerce_definer', 'public.team_invites', 'SELECT') AS select_grant,
              has_table_privilege('jp2_commerce_definer', 'public.team_invites', 'INSERT') AS insert_grant,
              has_table_privilege('jp2_commerce_definer', 'public.team_invites', 'UPDATE') AS update_grant`,
    );
    expect(definerInviteGrants.rows[0].select_grant).toBe(true);
    expect(definerInviteGrants.rows[0].insert_grant).toBe(true);
    expect(definerInviteGrants.rows[0].update_grant).toBe(true);

    const definerColumnGrants = await client.query(
      `SELECT has_column_privilege('jp2_commerce_definer', 'public.users', 'status', 'UPDATE') AS status_update,
              has_column_privilege('jp2_commerce_definer', 'public.user_roles', 'revoked_at', 'UPDATE') AS revoked_at_update,
              has_column_privilege('jp2_commerce_definer', 'public.user_roles', 'revoked_by', 'UPDATE') AS revoked_by_update`,
    );
    expect(definerColumnGrants.rows[0].status_update).toBe(true);
    expect(definerColumnGrants.rows[0].revoked_at_update).toBe(true);
    expect(definerColumnGrants.rows[0].revoked_by_update).toBe(true);

    await expect(verifyAppliedMigrations(client, [...PENDING])).resolves.toBeUndefined();

    // The full schema now matches the repository inventory, including the two
    // pending effects.
    const objects = await readSchemaObjects(client);
    const inventory = await loadSchemaInventory();
    expect(checkSchemaAgainstInventory(objects, inventory)).toEqual([]);
  }, 120_000);

  it('re-issues a stale pending invite atomically (expiry replaces, history kept)', async () => {
    // The test database is not seeded, so the actor is created directly: a
    // MASTER_ADMIN role plus its carrier and an authenticated session — the
    // opaque credential is passed to the function, never a GUC.
    const masterRole = await client.query(
      `INSERT INTO roles (code, name, profile_type, scope, is_system)
       VALUES ('master_global', 'Administrador master', 'MASTER_ADMIN', 'GLOBAL', true)
       RETURNING id`,
    );
    const master = await client.query(
      `INSERT INTO users (email_normalized, email, full_name, password_hash, status, updated_at)
       VALUES ('re-invite-admin@mission3.test', 're-invite-admin@mission3.test', $1, 'not-the-real-hash', 'ACTIVE', now())
       RETURNING id`,
      ['Re-invite Admin'],
    );
    const masterId = master.rows[0].id as string;
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, granted_by)
       VALUES ($1, $2, NULL)`,
      [masterId, masterRole.rows[0].id],
    );

    const sessionSecret = createHash('sha256').update('re-invite-session-secret', 'utf8').digest('base64url');
    const sessionId = '00000000-0000-4000-8000-000000000201';
    const sessionToken = `${sessionId}.${sessionSecret}`;
    const refreshHash = createHash('sha256').update(sessionSecret, 'utf8').digest('base64url');
    await client.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, csrf_token_hash, expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, 'csrf-re-invite', now() + interval '30 days', now(), now())`,
      [sessionId, masterId, refreshHash],
    );

    const hash = 'b'.repeat(96);
    const email = 're-invite-after-expiry@mission3.test';
    const first = await client.query(
      `SELECT jp2_commerce.jp2_create_team_invite($1, $2, 'CONSULTA', $3, now() + interval '1 hour') AS id`,
      [sessionToken, email, hash],
    );
    const firstId = first.rows[0].id as string;

    // Force the invite stale — an expired PENDING invite must be replaced,
    // not left blocking the new one.
    await client.query(
      `UPDATE team_invites SET expires_at = now() - interval '1 hour' WHERE id = $1`,
      [firstId],
    );

    const second = await client.query(
      `SELECT jp2_commerce.jp2_create_team_invite($1, $2, 'CONSULTA', $3, now() + interval '1 hour') AS id`,
      [sessionToken, email, hash],
    );
    const secondId = second.rows[0].id as string;
    expect(secondId).not.toBe(firstId);

    const staleRow = await client.query(`SELECT status FROM team_invites WHERE id = $1`, [firstId]);
    expect(staleRow.rows[0].status).toBe('EXPIRED');

    const newRow = await client.query(
      `SELECT status, email, token_hash, invited_by FROM team_invites WHERE id = $1`,
      [secondId],
    );
    expect(newRow.rows[0].status).toBe('PENDING');
    expect(newRow.rows[0].email).toBe(email);
    expect(newRow.rows[0].token_hash).toBe(hash);
    expect(newRow.rows[0].invited_by).toBe(masterId);

    // The stale invite is kept as history — still present, never deleted.
    const all = await client.query(
      `SELECT COUNT(*)::int AS count FROM team_invites WHERE email_normalized = $1`,
      [email],
    );
    expect(all.rows[0].count).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it('reports already_current on the second run (never re-applies)', async () => {
    const report = await runControlledMigration({ adminUrl: db.adminUrl });
    expect(report.status).toBe('already_current');
    const rows = await readMigrationHistory(client);
    expect(rows).toHaveLength(22);
    // No duplicates, no re-creation: every official migration appears exactly once.
    for (const name of rows.map((row) => row.migrationName)) {
      expect(rows.filter((row) => row.migrationName === name)).toHaveLength(1);
    }
  }, 120_000);

  it('rejects a divergent migration checksum (without mutating the schema)', async () => {
    const original = await client.query(
      `SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261227000000_crm_intelligence'`,
    );
    try {
      await client.query(`UPDATE _prisma_migrations SET checksum = 'divergent' WHERE migration_name = '20261227000000_crm_intelligence'`);
      const verdict = await analyzeMigrationState(client);
      expect(verdict.kind).toBe('rejected');
      const after = await client.query(`SELECT count(*)::int AS count FROM _prisma_migrations`);
      expect(after.rows[0].count).toBe(22);
    } finally {
      await client.query(`UPDATE _prisma_migrations SET checksum = $1 WHERE migration_name = '20261227000000_crm_intelligence'`, [original.rows[0].checksum]);
    }
  });

  it('rejects an unknown history row', async () => {
    try {
      await client.query(
        `INSERT INTO _prisma_migrations (id, migration_name, checksum, finished_at, logs, rolled_back_at, applied_steps_count)
         VALUES ('19990101000000_unknown', '19990101000000_unknown', 'deadbeef', now(), '', NULL, 1)`,
      );
      const verdict = await analyzeMigrationState(client);
      expect(verdict.kind).toBe('rejected');
      if (verdict.kind === 'rejected') expect(verdict.reason).toContain('non-official');
    } finally {
      await client.query(`DELETE FROM _prisma_migrations WHERE migration_name = '19990101000000_unknown'`);
    }
  });

  it('rejects an incomplete migration row', async () => {
    try {
      await client.query(`UPDATE _prisma_migrations SET finished_at = NULL WHERE migration_name = '20261227000000_crm_intelligence'`);
      const verdict = await analyzeMigrationState(client);
      expect(verdict.kind).toBe('rejected');
      if (verdict.kind === 'rejected') expect(verdict.reason).toContain('incomplete');
    } finally {
      await client.query(`UPDATE _prisma_migrations SET finished_at = now() WHERE migration_name = '20261227000000_crm_intelligence'`);
    }
  });

  it('rejects a rolled-back migration row', async () => {
    try {
      await client.query(`UPDATE _prisma_migrations SET rolled_back_at = now() WHERE migration_name = '20261227000000_crm_intelligence'`);
      const verdict = await analyzeMigrationState(client);
      expect(verdict.kind).toBe('rejected');
      if (verdict.kind === 'rejected') expect(verdict.reason).toContain('rolled-back');
    } finally {
      await client.query(`UPDATE _prisma_migrations SET rolled_back_at = NULL WHERE migration_name = '20261227000000_crm_intelligence'`);
    }
  });

  it('rejects a pending migration whose impact is not declared — nothing applied, no history, no schema change', async () => {
    // Build a migration the controlled flow must refuse: an extra migration
    // after the 17 official ones, with no impact declaration. The controlled
    // flow must reject BEFORE anything is applied.
    const inventory = await loadSchemaInventory();
    const fakeInventory = {
      ...inventory,
      migrationNames: [...inventory.migrationNames, '20261232000000_unknown_impact' as never],
    };

    // Snapshot everything before the attempt.
    const historyBefore = await readMigrationHistory(client);
    const objectsBefore = await readSchemaObjects(client);
    const tablesBefore = await client.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );

    await expect(runControlledMigration({ adminUrl: db.adminUrl, inventory: fakeInventory as typeof inventory })).rejects.toThrow(/unknown pending migration/);

    // A second guard: the impact-validation function itself must reject the
    // unknown migration without applying anything or creating a history row.
    await expect(validatePendingImpact(client, ['20261232000000_unknown_impact'])).rejects.toThrow(/unknown pending migration/);

    const historyAfter = await readMigrationHistory(client);
    expect(historyAfter.length).toBe(historyBefore.length);
    expect(historyAfter.map((row) => row.migrationName)).not.toContain('20261232000000_unknown_impact');
    for (const row of historyAfter) {
      const before = historyBefore.find((beforeRow) => beforeRow.migrationName === row.migrationName);
      expect(row.checksum).toBe(before?.checksum);
    }

    const objectsAfter = await readSchemaObjects(client);
    expect(objectsAfter.map((object) => `${object.name}:${object.kind}`)).toEqual(
      objectsBefore.map((object) => `${object.name}:${object.kind}`),
    );

    const tablesAfter = await client.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    expect(tablesAfter.rows).toEqual(tablesBefore.rows);
  });

  it('executes the change-password function as SECURITY DEFINER with RLS-derived identity', async () => {
    // Create a synthetic user + session directly (the file-local test DB is disposable).
    const user = await client.query(
      `INSERT INTO users (id, email_normalized, email, full_name, password_hash, status, must_change_password, updated_at)
       VALUES (gen_random_uuid(), $1, $1, $2, 'not-the-real-hash', 'ACTIVE', true, now()) RETURNING id`,
      ['rls-test@mission3.test', 'RLS Test'],
    );
    const masterId = user.rows[0].id as string;
    await client.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, csrf_token_hash, expires_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, 'refresh-rls', 'csrf-rls', now() + interval '30 days', now(), now())`,
      [masterId],
    );
    const fakeHash = `$argon2id$v=19$m=19456,t=2,p=1$${'A'.repeat(60)}`;
    try {
      await client.query(`SELECT set_config('app.user_id', '${masterId}', false)`);
      const out = await client.query(
        `SELECT jp2_commerce.jp2_change_password('${masterId}', '${fakeHash}') AS id`,
      );
      expect(out.rows[0].id).toBe(masterId);

      const after = await client.query(
        `SELECT password_hash, must_change_password FROM users WHERE id = '${masterId}'`,
      );
      expect(after.rows[0].password_hash).toBe(fakeHash);
      expect(after.rows[0].must_change_password).toBe(false);

      const sessions = await client.query(
        `SELECT revoked_at, mfa_verified_at FROM sessions WHERE user_id = '${masterId}'`,
      );
      expect(sessions.rows[0].revoked_at).not.toBeNull();
      expect(sessions.rows[0].mfa_verified_at).toBeNull();
    } finally {
      await client.query(`SELECT set_config('app.user_id', '', false)`);
    }
  });

  it('refuses a mismatched identity (FORBIDDEN)', async () => {
    const a = await client.query(`INSERT INTO users (email_normalized, email, full_name, updated_at)
       VALUES ($1, $1, $2, now()) RETURNING id`, ['rls-mismatch-a@mission3.test', 'RLS A']);
    const b = await client.query(`INSERT INTO users (email_normalized, email, full_name, updated_at)
       VALUES ($1, $1, $2, now()) RETURNING id`, ['rls-mismatch-b@mission3.test', 'RLS B']);
    try {
      await client.query(`SELECT set_config('app.user_id', '${a.rows[0].id}', false)`);
      await expect(client.query(
        `SELECT jp2_commerce.jp2_change_password('${b.rows[0].id}', '$argon2id$v=19$m=19456,t=2,p=1$${'A'.repeat(60)}')`,
      )).rejects.toThrow(/FORBIDDEN/);
    } finally {
      await client.query(`SELECT set_config('app.user_id', '', false)`);
    }
  });

  it('refuses a non-Argon2id hash', async () => {
    const id = await client.query(`INSERT INTO users (email_normalized, email, full_name, updated_at)
       VALUES ($1, $1, $2, now()) RETURNING id`, ['rls-invalid@mission3.test', 'RLS Invalid']);
    try {
      await client.query(`SELECT set_config('app.user_id', '${id.rows[0].id}', false)`);
      await expect(client.query(
        `SELECT jp2_commerce.jp2_change_password('${id.rows[0].id}', 'not-argon2id')`,
      )).rejects.toThrow(/INVALID_PASSWORD_HASH/);
    } finally {
      await client.query(`SELECT set_config('app.user_id', '', false)`);
    }
  });

  it('keeps the exact checksum of the official files (no forging)', async () => {
    const rows = await readMigrationHistory(client);
    for (const row of rows) {
      expect(row.checksum).toBe(migrationFileChecksum(row.migrationName));
    }
  });
});

describe('mission 3 — already-current state must be verified, never assumed', () => {
  it('passes the full verification on the current database', async () => {
    await expect(verifyAlreadyCurrent(client)).resolves.toBeUndefined();
    const verdict = await analyzeMigrationState(client);
    expect(verdict.kind).toBe('already_current');
  });

  it('rejects a missing users.must_change_password column (history is complete)', async () => {
    await client.query('ALTER TABLE users DROP COLUMN must_change_password');
    try {
      const verdict = await analyzeMigrationState(client);
      expect(verdict.kind).toBe('rejected');
      if (verdict.kind === 'rejected') expect(verdict.reason).toContain('must_change_password');
      await expect(runControlledMigration({ adminUrl: db.adminUrl })).rejects.toThrow(/must_change_password/);
    } finally {
      await client.query('ALTER TABLE users ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT false');
      // Re-creating the column drops its column-level grants — restore the
      // narrow definer grant the recovery migration must keep present.
      await client.query('GRANT UPDATE ("password_hash", "must_change_password") ON users TO jp2_commerce_definer');
    }
  });

  it('rejects a missing jp2_commerce.jp2_change_password function (history is complete)', async () => {
    const migrationSql = readFileSync('prisma/migrations/20261229000000_change_password_function/migration.sql', 'utf8');
    await client.query('DROP FUNCTION jp2_commerce.jp2_change_password(uuid, text)');
    try {
      const verdict = await analyzeMigrationState(client);
      expect(verdict.kind).toBe('rejected');
      await expect(runControlledMigration({ adminUrl: db.adminUrl })).rejects.toThrow();
    } finally {
      // Restore the exact official definition (same file the migration applied).
      await client.query(migrationSql);
    }
    await client.query('REVOKE ALL ON FUNCTION jp2_commerce.jp2_change_password(uuid, text) FROM PUBLIC');
    await client.query('GRANT EXECUTE ON FUNCTION jp2_commerce.jp2_change_password(uuid, text) TO jp2_runtime');
    const after = await analyzeMigrationState(client);
    expect(after.kind).toBe('already_current');
  });

  it('rejects wrong function grants (PUBLIC EXECUTE + no runtime EXECUTE)', async () => {
    // Break the grants the official migration applied: PUBLIC must NOT have
    // EXECUTE and jp2_runtime must.
    await client.query('REVOKE ALL ON FUNCTION jp2_commerce.jp2_change_password(uuid, text) FROM jp2_runtime');
    await client.query('GRANT EXECUTE ON FUNCTION jp2_commerce.jp2_change_password(uuid, text) TO PUBLIC');
    try {
      await expect(verifyAlreadyCurrent(client)).rejects.toThrow(/jp2_runtime|PUBLIC/);
      const verdict = await analyzeMigrationState(client);
      expect(verdict.kind).toBe('rejected');
    } finally {
      await client.query('REVOKE ALL ON FUNCTION jp2_commerce.jp2_change_password(uuid, text) FROM PUBLIC');
      await client.query('GRANT EXECUTE ON FUNCTION jp2_commerce.jp2_change_password(uuid, text) TO jp2_runtime');
    }
    const after = await analyzeMigrationState(client);
    expect(after.kind).toBe('already_current');
  });

  it('rejects a schema divergence (unexpected table present)', async () => {
    await client.query('CREATE TABLE public.mystery_drift_table (id integer)');
    try {
      const verdict = await analyzeMigrationState(client);
      expect(verdict.kind).toBe('rejected');
      if (verdict.kind === 'rejected') expect(verdict.reason).toContain('unexpected table');
      await expect(runControlledMigration({ adminUrl: db.adminUrl })).rejects.toThrow(/mystery_drift_table/);
    } finally {
      await client.query('DROP TABLE public.mystery_drift_table');
    }
    const after = await analyzeMigrationState(client);
    expect(after.kind).toBe('already_current');
  });

  it('rejects a schema divergence (unexpected materialized view present)', async () => {
    await client.query('CREATE MATERIALIZED VIEW public.mystery_drift_view AS SELECT 1 AS one');
    try {
      const verdict = await analyzeMigrationState(client);
      expect(verdict.kind).toBe('rejected');
      if (verdict.kind === 'rejected') expect(verdict.reason).toContain('materialized view');
    } finally {
      await client.query('DROP MATERIALIZED VIEW public.mystery_drift_view');
    }
    const after = await analyzeMigrationState(client);
    expect(after.kind).toBe('already_current');
  });
});
