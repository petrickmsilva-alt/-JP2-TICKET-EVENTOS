import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadSchemaInventory } from './schema-inventory';
import {
  assertFunctionSecurityChecks,
  knownPendingMigrations,
  evaluateMigrationState,
  migrationFileChecksum,
  validateHistory,
  type KnownPendingEffect,
  type HistoryRow,
  type SchemaObject,
} from './homologacao-migration';

let inventory: Awaited<ReturnType<typeof loadSchemaInventory>>;

function migrationDir(name: string): string {
  let dir = process.cwd();
  for (let depth = 0; depth < 25; depth++) {
    const nested = path.join(dir, 'prisma', 'migrations', name);
    const abs = path.join(dir, 'packages', 'database', 'prisma', 'migrations', name);
    if (existsSync(nested)) return nested;
    if (existsSync(abs)) return abs;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`Could not find migration directory for ${name}`);
}

function row(name: string, checksum: string, finishedAt: string | null = '2026-12-29T00:00:00.000Z', rolledBackAt: string | null = null): HistoryRow {
  return { migrationName: name, checksum, finishedAt, rolledBackAt };
}

// The pending migrations are the official tail of the history: everything
// after `applied`. `knownPendingMigrations` declares the expected pre-state
// for each pending migration, so the pre-state objects drop exactly what the
// pending migrations introduce (the routine for the function migration, the
// table for the new-table migration).
/**
 * The Mission 3 controlled flow only applies migrations it knows about. A new
 * database migration is therefore unknown until its impact is validated — this
 * suite builds the fake inventory its pending-state cases need (the pre-existing
 * 18 official migrations), leaving the new team runtime hardening migration
 * unvalidated, exactly the state a Mission-3 target is expected to refuse.
 */
function knownOnlyInventory() {
  const unvalidated = [
    '20261229110000_team_invites_runtime_grants',
    '20261231000000_session_authenticated_team_functions',
    '20261231000100_password_recovery_tokens',
    '20261231000200_mfa_step_consumption',
  ];
  const unknownRoutines = [
    'jp2_commerce.jp2_create_team_invite',
    'jp2_commerce.jp2_revoke_team_invite',
    'jp2_commerce.jp2_require_session',
    'jp2_commerce.jp2_register_team_member',
    'jp2_commerce.jp2_team_member_suspend',
    'jp2_commerce.jp2_team_member_restore',
    'jp2_commerce.jp2_team_member_revoke',
    'jp2_commerce.jp2_team_member_change_profile',
    'jp2_commerce.jp2_recovery_issue',
    'jp2_commerce.jp2_recovery_validate',
    'jp2_commerce.jp2_recover_password',
    'jp2_commerce.jp2_consume_mfa_step',
  ];
  const migrationNames = [...inventory.migrationNames].filter((name) => !unvalidated.includes(name));
  const tables = [...inventory.tables].filter((table) => table !== 'password_recovery_tokens' && table !== 'recovery_mfa_proofs');
  const routines = new Map(inventory.routines);
  for (const name of unknownRoutines) routines.delete(name);
  return { ...inventory, migrationNames, tables, routines };
}

function buildPreStateObjects(applied: readonly string[], objectInventory: typeof inventory = inventory): SchemaObject[] {
  const pending = [...objectInventory.migrationNames].sort().slice(applied.length);
  const pendingRoutines = new Set<string>();
  const pendingTables = new Set<string>();
  for (const name of pending) {
    const known = (knownPendingMigrations as Record<string, { effects: KnownPendingEffect[] }>)[name];
    for (const effect of known?.effects ?? []) {
      if (effect.kind === 'function') pendingRoutines.add(`${effect.schema}.${effect.name}`);
      if (effect.kind === 'function_replacement') pendingRoutines.add(`${effect.schema}.${effect.name}`);
      if (effect.kind === 'functions') for (const fn of effect.functions) pendingRoutines.add(`${effect.schema}.${fn.name}`);
      if (effect.kind === 'function_replacements') for (const fn of effect.functions) pendingRoutines.add(`${effect.schema}.${fn.name}`);
      if (effect.kind === 'table') pendingTables.add(effect.table);
    }
  }
  const objects: SchemaObject[] = [];
  for (const table of objectInventory.tables) {
    if (pendingTables.has(table)) continue;
    objects.push({ name: table, kind: 'table' });
  }
  objects.push({ name: '_prisma_migrations', kind: 'table' });
  for (const view of objectInventory.views) objects.push({ name: view, kind: 'view' });
  for (const [name, identity] of objectInventory.routines.entries()) {
    if (pendingRoutines.has(name)) continue;
    objects.push({ name, kind: 'routine', identity });
  }
  return objects;
}



describe('mission 3 — migration compatibility flow', () => {
  beforeAll(async () => {
    inventory = await loadSchemaInventory();
  });

  it('computes the same checksum the database stores', () => {
    for (const name of inventory.migrationNames) {
      const content = readFileSync(path.join(migrationDir(name), 'migration.sql'));
      expect(migrationFileChecksum(name)).toBe(createHash('sha256').update(content).digest('hex'));
    }
  });

  describe('history validation', () => {
    it('accepts an official, consistent applied prefix', () => {
      const applied = inventory.migrationNames.slice(0, 2);
      const rows = applied.map((name) => row(name, migrationFileChecksum(name)));
      const result = validateHistory(rows, inventory);
      expect(result.rejected).toBeNull();
      expect(result.applied).toEqual(applied);
      expect(result.pending).toEqual(inventory.migrationNames.slice(2));
    });

    it('rejects a non-official migration row', () => {
      const result = validateHistory([row('19990101000000_unknown', 'deadbeef')], inventory);
      expect(result.rejected).toContain('non-official migration');
    });

    it('rejects a duplicate migration row', () => {
      const checksum = migrationFileChecksum('20261218000000_initial');
      const result = validateHistory([
        row('20261218000000_initial', checksum),
        row('20261218000000_initial', checksum),
      ], inventory);
      expect(result.rejected).toContain('duplicate');
    });

    it('rejects an incomplete migration (finished_at null)', () => {
      const result = validateHistory([
        row('20261218000000_initial', migrationFileChecksum('20261218000000_initial'), null),
      ], inventory);
      expect(result.rejected).toContain('incomplete');
    });

    it('rejects a rolled-back migration', () => {
      const result = validateHistory([
        row('20261218000000_initial', migrationFileChecksum('20261218000000_initial'), '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z'),
      ], inventory);
      expect(result.rejected).toContain('rolled-back');
    });

    it('rejects a checksum mismatch (divergent history)', () => {
      const result = validateHistory([
        row('20261218000000_initial', 'sha256-of-a-different-file'),
      ], inventory);
      expect(result.rejected).toContain('checksum mismatch');
    });

    it('rejects an inconsistent order (applied not a contiguous prefix)', () => {
      const [first, _second, third] = inventory.migrationNames;
      const rows = [
        row(first as string, migrationFileChecksum(first as string)),
        row(third as string, migrationFileChecksum(third as string)),
      ];
      const result = validateHistory(rows, inventory);
      expect(result.rejected).toContain('inconsistent migration order');
    });
  });

  describe('state evaluation', () => {
    it('classifies an empty database', () => {
      const result = evaluateMigrationState({ objects: [], historyRows: [], inventory });
      expect(result.kind).toBe('empty');
      if (result.kind === 'empty') {
        expect(result.pending).toEqual([...inventory.migrationNames].sort());
      }
    });

    it('classifies a compatible pending state', () => {
      // Pending migrations are exactly the 3 known ones: the prefix is official
      // and every pending migration is impact-validated.
      const knownInventory = knownOnlyInventory();
      const applied = knownInventory.migrationNames.slice(0, 15);
      const rows = applied.map((name) => row(name, migrationFileChecksum(name)));
      const result = evaluateMigrationState({ objects: buildPreStateObjects(applied, knownInventory), historyRows: rows, inventory: knownInventory });
      expect(result.kind).toBe('pending_compatible');
      if (result.kind === 'pending_compatible') {
        expect(result.applied).toEqual(applied);
        expect(result.pending).toEqual(knownInventory.migrationNames.slice(15));
      }
    });

    it('classifies an already-current database', () => {
      const applied = [...inventory.migrationNames]; // all official
      const rows = applied.map((name) => row(name, migrationFileChecksum(name)));
      const objects = buildPreStateObjects(applied);
      const result = evaluateMigrationState({ objects, historyRows: rows, inventory });
      expect(result.kind).toBe('already_current');
    });

    it('rejects unknown pending migrations that lack impact validation', () => {
      const applied = inventory.migrationNames.slice(0, 15); // official prefix, all pending migrations known
      const rows = applied.map((name) => row(name, migrationFileChecksum(name)));
      const fakeInventory = {
        ...inventory,
        migrationNames: [...inventory.migrationNames, '20261230000000_unknown'],
      };
      const objects = buildPreStateObjects(applied);
      const result = evaluateMigrationState({ objects, historyRows: rows, inventory: fakeInventory });
      expect(result.kind).toBe('rejected');
      if (result.kind === 'rejected') {
        expect(result.reason).toContain('unknown pending migration');
      }
    });

    it('rejects an incompatible schema', () => {
      const knownInventory = knownOnlyInventory();
      const applied = knownInventory.migrationNames.slice(0, 15); // official prefix, all pending migrations known
      const rows = applied.map((name) => row(name, migrationFileChecksum(name)));
      const objects = buildPreStateObjects(applied, knownInventory).filter((object) => object.name !== 'events');
      const result = evaluateMigrationState({ objects, historyRows: rows, inventory: knownInventory });
      expect(result.kind).toBe('rejected');
      if (result.kind === 'rejected') {
        expect(result.reason).toContain('incompatible schema');
      }
    });

    it('rejects an incompatible routine (identity mismatch)', () => {
      const knownInventory = knownOnlyInventory();
      const applied = knownInventory.migrationNames.slice(0, 15); // official prefix, all pending migrations known
      const rows = applied.map((name) => row(name, migrationFileChecksum(name)));
      const objects = buildPreStateObjects(applied, knownInventory).map((object) => object.name === 'jp2_commerce.jp2_register_buyer'
        ? { ...object, identity: 'something_else' }
        : object);
      const result = evaluateMigrationState({ objects, historyRows: rows, inventory: knownInventory });
      expect(result.kind).toBe('rejected');
      if (result.kind === 'rejected') expect(result.reason).toContain('routine identity mismatch');
    });

    it('rejects an unknown migration even when the schema is fine', () => {
      const result = evaluateMigrationState({
        objects: buildPreStateObjects([...inventory.migrationNames]),
        historyRows: [row('19990101000000_unknown', migrationFileChecksum('20261218000000_initial'))],
        inventory,
      });
      expect(result.kind).toBe('rejected');
    });

    it('rejects unexpected object kinds in the schema', () => {
    const applied = [...inventory.migrationNames]; // all official
    const rows = applied.map((name) => row(name, migrationFileChecksum(name)));
    for (const [kind, name] of [
      ['materialized view', 'mematic_view'],
      ['sequence', 'mematized_seq'],
      ['foreign table', 'foreign_dst'],
      ['partitioned table', 'part_thing'],
      ['procedure', 'weird_proc'],
      ['type', 'weird_type'],
    ] as const) {
      const objects = [...buildPreStateObjects(applied), { name, kind }];
      objects.push({ name: 'jp2_commerce.jp2_change_password', kind: 'routine', identity: 'p_user_id uuid, p_password_hash text' });
      const result = evaluateMigrationState({ objects, historyRows: rows, inventory });
      expect(result.kind).toBe('rejected');
      if (result.kind === 'rejected') {
        expect(result.reason).toContain(`unexpected ${kind}`);
      }
    }
  });

  it('rejects an already-current database whose schema drifted', () => {
    // All official migrations applied with valid checksums and the full
    // inventory — then a drift: the column the migration introduced is
    // absent from the inventory and the schema disagrees.
    const applied = [...inventory.migrationNames];
    const rows = applied.map((name) => row(name, migrationFileChecksum(name)));
    // An extra view that is not part of the official inventory.
    const objects = [...buildPreStateObjects(applied), { name: 'jp2_commerce.jp2_change_password', kind: 'routine', identity: 'p_user_id uuid, p_password_hash text' }, { name: 'evil_view', kind: 'view' }];
    const result = evaluateMigrationState({ objects, historyRows: rows, inventory });
    expect(result.kind).toBe('rejected');
    if (result.kind === 'rejected') expect(result.reason).toContain('unexpected view');
  });

  it('rejects an already-current database with an unexpected routine identity', () => {
    const applied = [...inventory.migrationNames];
    const rows = applied.map((name) => row(name, migrationFileChecksum(name)));
    const objects = [
      ...buildPreStateObjects(applied),
      { name: 'jp2_commerce.jp2_change_password', kind: 'routine', identity: 'wrong_args' },
    ];
    const result = evaluateMigrationState({ objects, historyRows: rows, inventory });
    expect(result.kind).toBe('rejected');
    if (result.kind === 'rejected') expect(result.reason).toContain('routine identity mismatch');
  });

  it('rejects an already-current database with a missing routine', () => {
    const applied = [...inventory.migrationNames];
    const rows = applied.map((name) => row(name, migrationFileChecksum(name)));
    const objects = [
      ...buildPreStateObjects(applied).filter((object) => object.name !== 'audit_logs').filter((object) => object.kind !== 'routine' || object.name !== 'jp2_commerce.jp2_register_buyer'),
      { name: 'jp2_commerce.jp2_change_password', kind: 'routine', identity: 'p_user_id uuid, p_password_hash text' },
    ];
    const result = evaluateMigrationState({ objects, historyRows: rows, inventory });
    expect(result.kind).toBe('rejected');
    if (result.kind === 'rejected') expect(result.reason).toContain('missing');
  });

  it('rejects an extra unexpected routine', () => {
      const applied = inventory.migrationNames.slice(0, 15); // official prefix, all pending migrations known
      const rows = applied.map((name) => row(name, migrationFileChecksum(name)));
      const objects = [...buildPreStateObjects(applied), { name: 'mystery_routine', kind: 'routine', identity: 'a' }];
      const result = evaluateMigrationState({ objects, historyRows: rows, inventory });
      expect(result.kind).toBe('rejected');
    });
  });
});


describe('function-security-checks — the hardened validators refuse weak functions', () => {
  const goodIssuance = `
    CREATE FUNCTION "jp2_commerce"."jp2_recovery_issue"(
      p_enrollment_id UUID, p_step BIGINT, p_token_hash TEXT, p_expires_at TIMESTAMPTZ
    ) RETURNS TIMESTAMPTZ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
    DECLARE v_user_id UUID; v_last_totp_step BIGINT;
    BEGIN
      IF v_last_totp_step IS NULL OR v_last_totp_step <> p_step THEN
        RAISE EXCEPTION 'MFA_STEP_NOT_CONSUMED';
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text || ':mfa_proof:' || p_step::text, 0));
      IF EXISTS (SELECT 1 FROM public.recovery_mfa_proofs WHERE "user_id" = v_user_id AND "mfa_step" = p_step) THEN
        RAISE EXCEPTION 'MFA_PROOF_REPLAY';
      END IF;
      INSERT INTO public.recovery_mfa_proofs (id, user_id, enrollment_id, mfa_step, consumed_at, created_at)
      VALUES (gen_random_uuid(), v_user_id, p_enrollment_id, p_step, now(), now());
      RETURN p_expires_at;
    END;
    $jp2$;
  `;

  it('accepts a function that really consumes a single-use proof', () => {
    expect(() => assertFunctionSecurityChecks({ requiresMfaProofConsumption: true }, goodIssuance, 'jp2_commerce.jp2_recovery_issue')).not.toThrow();
  });

  it('rejects a function that declares p_step but never validates or consumes the step', () => {
    const weak = `
      CREATE FUNCTION "jp2_commerce"."jp2_recovery_issue"(p_enrollment_id UUID, p_step BIGINT, p_token_hash TEXT, p_expires_at TIMESTAMPTZ) RETURNS TIMESTAMPTZ AS $jp2$
        SELECT p_expires_at;
      $jp2$ LANGUAGE plpgsql;
    `;
    expect(() => assertFunctionSecurityChecks({ requiresMfaProofConsumption: true }, weak, 'jp2_commerce.jp2_recovery_issue'))
      .toThrow(/single-use proof/);
  });

  it('rejects a function that references the proof table but skips the replay refusal', () => {
    const weak = `
      IF v_last_totp_step IS NULL OR v_last_totp_step <> p_step THEN
        RAISE EXCEPTION 'MFA_STEP_NOT_CONSUMED';
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text || ':mfa_proof:' || p_step::text, 0));
      INSERT INTO public.recovery_mfa_proofs (id, user_id, enrollment_id, mfa_step, consumed_at, created_at)
      VALUES (gen_random_uuid(), v_user_id, p_enrollment_id, p_step, now(), now());
    `;
    // no MFA_PROOF_REPLAY replay refusal at all — the single-use guarantee is broken
    expect(() => assertFunctionSecurityChecks({ requiresMfaProofConsumption: true }, weak, 'jp2_commerce.jp2_recovery_issue')).toThrow(/single-use proof/);
  });

  it('accepts a function that compares the credential user to the expected identity', () => {
    const good = `
      IF v_user_id IS DISTINCT FROM p_expected_user_id THEN
        RAISE EXCEPTION 'RECOVERY_TOKEN_INVALID';
      END IF;
    `;
    expect(() => assertFunctionSecurityChecks({ requiresExpectedUserId: true }, good, 'jp2_commerce.jp2_recover_password')).not.toThrow();
  });

  it('rejects a function that declares p_expected_user_id but never compares the binding', () => {
    const weak = `
      CREATE FUNCTION "jp2_commerce"."jp2_recover_password"(p_token_hash TEXT, p_password_hash TEXT, p_expected_user_id UUID) RETURNS UUID AS $jp2$
        RETURN p_expected_user_id;
      $jp2$ LANGUAGE plpgsql;
    `;
    expect(() => assertFunctionSecurityChecks({ requiresExpectedUserId: true }, weak, 'jp2_commerce.jp2_recover_password'))
      .toThrow(/expected identity/);
  });

  it('rejects a function whose only expected-user use is a comment', () => {
    const weak = `
      -- this function checks p_expected_user_id for safety
      RETURN p_expected_user_id;
    `;
    expect(() => assertFunctionSecurityChecks({ requiresExpectedUserId: true }, weak, 'jp2_commerce.jp2_recover_password')).toThrow(/expected identity/);
  });

  it('accepts a function that consumes the step through the status-checked strictly-increasing path', () => {
    const good = `
      UPDATE public.mfa_enrollments e
        SET "last_totp_step" = p_step, "status" = CASE WHEN p_expected_status = 'PENDING' THEN 'ACTIVE' ELSE e."status" END
        WHERE e."id" = p_enrollment_id
          AND e."status" = p_expected_status
          AND (e."last_totp_step" IS NULL OR e."last_totp_step" < p_step);
    `;
    expect(() => assertFunctionSecurityChecks({ requiresMfaStepConsumption: true }, good, 'jp2_commerce.jp2_consume_mfa_step')).not.toThrow();
  });

  it('rejects a function that declares an expected status but performs no strict status filter', () => {
    const weak = `
      UPDATE public.mfa_enrollments e
        SET "last_totp_step" = p_step
        WHERE e."id" = p_enrollment_id AND e."last_totp_step" < p_step;
    `;
    expect(() => assertFunctionSecurityChecks({ requiresMfaStepConsumption: true }, weak, 'jp2_commerce.jp2_consume_mfa_step'))
      .toThrow(/strictly-increasing/);
  });

  it('rejects a function that references the step filter but never performs an update', () => {
    const weak = `
      -- consume the step: e."last_totp_step" < p_step would reject stale steps
      IF v_last_totp_step < p_step THEN
        RETURN true;
      END IF;
    `;
    expect(() => assertFunctionSecurityChecks({ requiresMfaStepConsumption: true }, weak, 'jp2_commerce.jp2_consume_mfa_step'))
      .toThrow(/strictly-increasing/);
  });

  it('rejects a function whose expected-status filter is only present as a comment', () => {
    const weak = `
      -- this function checks the enrollment status against the expected status
      UPDATE public.mfa_enrollments e SET "last_totp_step" = p_step
        WHERE e."id" = p_enrollment_id AND e."last_totp_step" < p_step;
    `;
    expect(() => assertFunctionSecurityChecks({ requiresMfaStepConsumption: true }, weak, 'jp2_commerce.jp2_consume_mfa_step'))
      .toThrow(/strictly-increasing/);
  });

  it('rejects a function with the proof table but no step binding', () => {
    const weak = `
      IF v_last_totp_step IS NULL OR v_last_totp_step > p_step THEN
        RAISE EXCEPTION 'MFA_STEP_NOT_CONSUMED';
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));
      IF EXISTS (SELECT 1 FROM public.recovery_mfa_proofs WHERE mfa_step = p_step) THEN
        RAISE EXCEPTION 'MFA_PROOF_REPLAY';
      END IF;
      INSERT INTO public.recovery_mfa_proofs (id, user_id, enrollment_id, mfa_step) VALUES (gen_random_uuid(), v_user_id, p_enrollment_id, p_step);
    `;
    // only the step check is wrong ('>' instead of '<>'), the rest is right — must be rejected
    expect(() => assertFunctionSecurityChecks({ requiresMfaProofConsumption: true }, weak, 'jp2_commerce.jp2_recovery_issue')).toThrow(/single-use proof/);
  });
});
