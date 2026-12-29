/**
 * Mission 3 — controlled, additive migration of an EXISTING Neon JP2 database.
 *
 * The dedicated Mission 2 bootstrap refuses any database that is not empty or
 * already fully validated: it requires a complete schema, a fully applied
 * migration history and no real data before migrations may run. That
 * requirement is correct for a brand-new dedicated database but is exactly
 * what makes an existing database unreachable.
 *
 * This module separates the states the mission requires:
 *  - empty             — no application schema exists; the legacy dedicated
 *                        bootstrap remains the right tool;
 *  - pending_compatible — official history, known pending migrations, compatible
 *                        schema: the controlled flow below;
 *  - already_current    — no pending official migrations; nothing to do;
 *  - rejected             — unknown/incomplete/divergent/incompatible
 *                          (case C): hard stop.
 *
 * The controlled flow applies only the genuinely pending official migrations
 * and verifies their effect before reporting success. It never forges history,
 * never re-applies completed migrations, never deletes or recreates anything
 * and never touches any table or row beyond the pending migration itself.
 */
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { loadSchemaInventory, type SchemaInventory } from './schema-inventory';

export type MigrationCompatibility =
  | { kind: 'empty'; pending: readonly string[] }
  | { kind: 'pending_compatible'; pending: readonly string[]; applied: readonly string[] }
  | { kind: 'already_current'; applied: readonly string[] }
  | { kind: 'rejected'; reason: string };

export interface HistoryRow {
  migrationName: string;
  checksum: string;
  finishedAt: string | null;
  rolledBackAt: string | null;
}

export interface SchemaObject {
  name: string;
  kind: string;
  identity?: string;
}

export type KnownPendingEffect =
  | { kind: 'column'; table: string; column: string }
  | { kind: 'function'; schema: string; name: string; identity: string };

export interface KnownPendingMigration {
  effect: KnownPendingEffect;
}

/**
 * The only migrations the controlled flow is allowed to apply. A migration
 * absent from this list is an unknown pending migration and is rejected — it
 * must declare and pass impact validation before it may be applied.
 */
export const knownPendingMigrations: Record<string, KnownPendingMigration> = {
  '20261228000000_must_change_password': {
    effect: { kind: 'column', table: 'users', column: 'must_change_password' },
  },
  '20261229000000_change_password_function': {
    effect: {
      kind: 'function',
      schema: 'jp2_commerce',
      name: 'jp2_change_password',
      identity: 'p_user_id uuid, p_password_hash text',
    },
  },
};

function packageRoot(): string {
  let dir = process.cwd();
  for (let depth = 0; depth < 25; depth++) {
    if (existsSync(path.join(dir, 'prisma', 'schema.prisma'))) return dir;
    const nested = path.join(dir, 'packages', 'database');
    if (existsSync(path.join(nested, 'prisma', 'schema.prisma'))) return nested;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('Could not locate packages/database/prisma/schema.prisma from the current working directory');
}

/** The checksum Prisma stores in _prisma_migrations is sha256 of the migration file. */
export function migrationFileChecksum(name: string): string {
  const migrationPath = path.join(packageRoot(), 'prisma', 'migrations', name, 'migration.sql');
  const content = readFileSync(migrationPath);
  return createHash('sha256').update(content).digest('hex');
}

export async function readMigrationHistory(client: Client): Promise<HistoryRow[]> {
  const result = await client.query<{
    migration_name: string; checksum: string; finished_at: string | null; rolled_back_at: string | null;
  }>(
    'SELECT migration_name, checksum, finished_at, rolled_back_at FROM public._prisma_migrations ORDER BY migration_name',
  );
  return result.rows.map((row) => ({
    migrationName: row.migration_name,
    checksum: row.checksum,
    finishedAt: row.finished_at,
    rolledBackAt: row.rolled_back_at,
  }));
}

/**
 * Reads the schema objects of the existing database: application tables, views
 * and routines (in public and jp2_commerce). Routine identity arguments come
 * from pg_get_function_identity_arguments, the same source the strict preflight
 * uses, so both validators speak the same language.
 */
export async function readSchemaObjects(client: Client): Promise<SchemaObject[]> {
  const objects = await client.query<{ name: string; kind: string }>(
    `SELECT CASE WHEN n.nspname = 'public' THEN c.relname ELSE n.nspname || '.' || c.relname END AS name,
            CASE c.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'partitioned table'
              WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view'
              WHEN 'f' THEN 'foreign table' WHEN 'S' THEN 'sequence'
              ELSE c.relkind::text END AS kind
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('public', 'jp2_commerce') AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')`,
  );
  const routines = await client.query<{ name: string; identity: string }>(
    `SELECT CASE WHEN n.nspname = 'public' THEN p.proname ELSE n.nspname || '.' || p.proname END AS name,
            pg_get_function_identity_arguments(p.oid) AS identity
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'jp2_commerce') AND p.prokind IN ('f', 'p')`,
  );
  return [
    ...objects.rows.map((row) => ({ name: row.name, kind: row.kind })),
    ...routines.rows.map((row) => ({ name: row.name, kind: 'routine', identity: row.identity })),
  ];
}

/**
 * Validates the raw history rows without touching the schema: no unknown
 * migrations, no duplicates, no incomplete or rolled-back rows, checksums that
 * match the migration files, and applied migrations that form a contiguous
 * prefix of the official ordering. Applied rows must equal the first N
 * official migrations, so any gap in the ordering rejects the history.
 */
export function validateHistory(
  rows: readonly HistoryRow[],
  inventory: SchemaInventory,
): { applied: string[]; pending: string[]; rejected: string | null } {
  const official = [...inventory.migrationNames].sort();
  const officialSet = new Set(official);
  const seen = new Set<string>();
  const applied: string[] = [];
  for (const row of rows) {
    if (!officialSet.has(row.migrationName)) {
      return { applied: [], pending: [], rejected: `found a non-official migration in the history: ${row.migrationName}` };
    }
    if (seen.has(row.migrationName)) {
      return { applied: [], pending: [], rejected: `found duplicate history row for migration: ${row.migrationName}` };
    }
    seen.add(row.migrationName);
    if (row.finishedAt === null) {
      return { applied: [], pending: [], rejected: `found an incomplete migration in the history: ${row.migrationName}` };
    }
    if (row.rolledBackAt !== null) {
      return { applied: [], pending: [], rejected: `found a rolled-back migration in the history: ${row.migrationName}` };
    }
    const expected = migrationFileChecksum(row.migrationName);
    if (row.checksum !== expected) {
      return { applied: [], pending: [], rejected: `found a checksum mismatch for migration: ${row.migrationName}` };
    }
    applied.push(row.migrationName);
  }

  const expectedPrefix = official.slice(0, applied.length);
  const sortedApplied = [...applied].sort();
  if (applied.length > expectedPrefix.length || expectedPrefix.join('|') !== sortedApplied.join('|')) {
    return {
      applied: [], pending: [],
      rejected: 'found an inconsistent migration order in the history: applied migrations are not a prefix of the official ordering',
    };
  }
  return { applied: expectedPrefix, pending: official.slice(applied.length), rejected: null };
}

/**
 * Compares the objects present in the database against the expected inventory
 * (tables, views and routines). Every object is required and must match;
 * anything unexpected is a hard stop.
 */
export function checkSchemaAgainstInventory(
  objects: readonly SchemaObject[],
  inventory: SchemaInventory,
): string[] {
  const tableNames = new Set(objects.filter((object) => object.kind === 'table').map((object) => object.name));
  const routineNames = new Set(objects.filter((object) => object.kind === 'routine').map((object) => object.name));
  const viewNames = new Set(objects.filter((object) => object.kind === 'view').map((object) => object.name));
  const problems: string[] = [];

  const expectedTables = new Set([...inventory.tables, '_prisma_migrations']);
  for (const table of expectedTables) {
    if (!tableNames.has(table)) problems.push(`missing table: ${table}`);
  }
  for (const name of tableNames) {
    if (!expectedTables.has(name)) problems.push(`unexpected table: ${name}`);
  }
  for (const view of inventory.views) {
    if (!viewNames.has(view)) problems.push(`missing view: ${view}`);
  }
  for (const name of viewNames) {
    if (!inventory.views.includes(name)) problems.push(`unexpected view: ${name}`);
  }
  for (const name of inventory.routines.keys()) {
    if (!routineNames.has(name)) problems.push(`missing routine: ${name}`);
  }
  for (const object of objects.filter((object) => object.kind === 'routine')) {
    const expected = inventory.routines.get(object.name);
    if (expected === undefined) problems.push(`unexpected routine: ${object.name}`);
    else if (expected !== object.identity) problems.push(`routine identity mismatch: ${object.name}`);
  }
  return problems;
}

/**
 * The inventory BEFORE the pending migrations are applied: the tables, views
 * and routines the repository expects, minus the routine(s) the pending
 * migrations introduce. A pending migration's expected effect must not be
 * required as present — that is the whole point of the controlled flow.
 */
function preStateInventory(
  inventory: SchemaInventory,
  pending: readonly string[],
  knownPending: Record<string, KnownPendingMigration>,
): SchemaInventory {
  if (pending.length === 0) return inventory;
  const routines = new Map(inventory.routines);
  for (const name of pending) {
    const effect = knownPending[name]?.effect;
    if (effect?.kind === 'function') routines.delete(`${effect.schema}.${effect.name}`);
  }
  return { ...inventory, routines };
}

/**
 * Reads and classifies the migration state of an existing database. Pure and
 * read-only — callers must not mutate anything on the way through. `objects`
 * and `historyRows` are inputs so the evaluation can be tested without a live
 * database.
 */
export function evaluateMigrationState(options: {
  objects: readonly SchemaObject[];
  historyRows: readonly HistoryRow[];
  inventory: SchemaInventory;
  knownPending?: Record<string, KnownPendingMigration>;
}): MigrationCompatibility {
  const knownPending = options.knownPending ?? knownPendingMigrations;
  const inventory = options.inventory;

  // A. Empty database: no application schema exists yet.
  if (options.objects.length === 0) {
    return { kind: 'empty', pending: [...inventory.migrationNames].sort() };
  }

  // History must be official, complete and consistent — no forge, no partial,
  // no divergence.
  const history = validateHistory(options.historyRows, inventory);
  if (history.rejected) return { kind: 'rejected', reason: history.rejected };

  if (history.pending.length === 0) {
    return { kind: 'already_current', applied: history.applied };
  }

  // Pending migrations must be impact-validated first; unknown ones reject.
  const unknownPending = history.pending.filter((name) => !knownPending[name]);
  if (unknownPending.length > 0) {
    return {
      kind: 'rejected',
      reason: `found unknown pending migration(s): ${unknownPending.join(', ')} — impact was not validated; refusing to apply`,
    };
  }

  // The schema must already match the pre-state inventory: tables, views and
  // routines the migrations create (except the pending ones). Anything else is
  // a hard stop (C).
  const preInventory = preStateInventory(inventory, history.pending, knownPending);
  const problems = checkSchemaAgainstInventory(options.objects, preInventory);
  if (problems.length > 0) {
    return { kind: 'rejected', reason: `found an incompatible schema: ${problems.join('; ')}` };
  }

  return { kind: 'pending_compatible', pending: history.pending, applied: history.applied };
}

/**
 * Live variant of the above: reads the schema objects and the raw history from
 * an existing database and classifies the state. Never mutates the database.
 */
export async function analyzeMigrationState(
  client: Client,
  inventory?: SchemaInventory,
  knownPending: Record<string, KnownPendingMigration> = knownPendingMigrations,
): Promise<MigrationCompatibility> {
  const inv = inventory ?? await loadSchemaInventory();
  const objects = await readSchemaObjects(client);
  // Empty database: no application schema exists — the history cannot even be
  // read (its table does not exist), and there is nothing to validate.
  if (objects.length === 0) {
    return { kind: 'empty', pending: [...inv.migrationNames].sort() };
  }
  const historyRows = await readMigrationHistory(client);
  return evaluateMigrationState({ objects, historyRows, inventory: inv, knownPending });
}

/**
 * Impact validation — the pre-state: the expected effect of each pending
 * migration must be genuinely absent before any migration is applied. Only
 * known pending migrations may be validated; anything else refuses to apply.
 */
export async function validatePendingImpact(
  client: Client,
  pending: readonly string[],
  knownPending: Record<string, KnownPendingMigration> = knownPendingMigrations,
): Promise<void> {
  for (const name of pending) {
    const effect = knownPending[name]?.effect;
    if (!effect) {
      throw new Error(
        `Migration ${name}: unknown pending migration; impact is not validated — refusing to apply`,
      );
    }
    if (effect.kind === 'column') {
      const result = await client.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
        [effect.table, effect.column],
      );
      if (result.rows.length > 0) {
        throw new Error(
          `Migration ${name}: the expected effect is already present (column "${effect.column}" exists on table "${effect.table}"). `
          + 'The history and the schema disagree; no migration will be applied.',
        );
      }
    } else {
      const result = await client.query(
        `SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE p.proname = $1 AND n.nspname = $2`,
        [effect.name, effect.schema],
      );
      if (result.rows.length > 0) {
        throw new Error(
          `Migration ${name}: the expected effect is already present (function "${effect.name}" exists in schema "${effect.schema}"). `
          + 'The history and the schema disagree; no migration will be applied.',
        );
      }
    }
  }
}

/**
 * The full-inventory consistency check used by the post-migration verification.
 * Returns the list of drift problems (empty when consistent).
 */
export function postApplyProblems(
  objects: readonly SchemaObject[],
  inventory: SchemaInventory,
): string[] {
  return checkSchemaAgainstInventory(objects, inventory);
}

/**
 * Verifies the state AFTER the migrations were applied: the history rows are
 * present and consistent, the effects are genuinely present (and match the
 * expected structural facts), and the complete schema — now matching the full
 * repository inventory — is back in place. This is the "effect actually
 * present" proof; it is never skipped.
 */
export async function verifyAppliedMigrations(
  client: Client,
  pending: readonly string[],
  inventory?: SchemaInventory,
): Promise<void> {
  const inv = inventory ?? await loadSchemaInventory();
  const rows = await readMigrationHistory(client);
  const byName = new Map(rows.map((row) => [row.migrationName, row]));
  for (const name of pending) {
    const row = byName.get(name);
    if (!row) throw new Error(`Pending migration ${name}: history row is missing after migration`);
    if (row.finishedAt === null || row.rolledBackAt !== null) {
      throw new Error(`Pending migration ${name}: migration was not completed after migration`);
    }
    if (row.checksum !== migrationFileChecksum(name)) {
      throw new Error(`Pending migration ${name}: checksum mismatch after migration`);
    }
  }

  for (const name of pending) {
    const effect = knownPendingMigrations[name]?.effect;
    if (!effect) continue;
    if (effect.kind === 'column') await verifyColumnPresent(client, name, effect);
    else await verifyFunctionPresent(client, name, effect);
  }

  const objects = await readSchemaObjects(client);
  const problems = postApplyProblems(objects, inv);
  if (problems.length > 0) {
    throw new Error(`Applied migrations left schema drift: ${problems.join('; ')}`);
  }
}

async function verifyColumnPresent(
  client: Client,
  migrationName: string,
  effect: { table: string; column: string },
): Promise<void> {
  const result = await client.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [effect.table, effect.column],
  );
  if (result.rows.length !== 1) {
    throw new Error(`Pending migration ${migrationName}: expected column ${effect.table}.${effect.column} is missing after migration`);
  }
}

async function verifyFunctionPresent(
  client: Client,
  migrationName: string,
  effect: { schema: string; name: string; identity: string },
): Promise<void> {
  const result = await client.query(
    `SELECT pg_get_function_identity_arguments(p.oid) AS identity, p.prosecdef
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = $1 AND p.proname = $2`,
    [effect.schema, effect.name],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error(`Pending migration ${migrationName}: expected routine ${effect.schema}.${effect.name} is missing after migration`);
  }
  if (row.identity !== effect.identity) {
    throw new Error(`Pending migration ${migrationName}: routine ${effect.schema}.${effect.name} has unexpected identity arguments: ${row.identity}`);
  }
  if (row.prosecdef !== true) {
    throw new Error(`Pending migration ${migrationName}: routine ${effect.schema}.${effect.name} must be SECURITY DEFINER`);
  }

  const definition = await client.query(
    `SELECT pg_get_functiondef(p.oid) AS definition
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = $1 AND p.proname = $2`,
    [effect.schema, effect.name],
  );
  const text = definition.rows[0]?.definition ?? '';
  if (!text.includes('jp2_current_user_id')) {
    throw new Error(`Pending migration ${migrationName}: routine ${effect.schema}.${effect.name} must re-derive identity from the RLS context (jp2_current_user_id)`);
  }
  if (!text.includes('$argon2id$')) {
    throw new Error(`Pending migration ${migrationName}: routine ${effect.schema}.${effect.name} must validate Argon2id hashes`);
  }
  if (!/revoked_at/.test(text)) {
    throw new Error(`Pending migration ${migrationName}: routine ${effect.schema}.${effect.name} must revoke sessions`);
  }

  const grants = await client.query(
    `SELECT NOT EXISTS (SELECT FROM aclexplode(p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_execute_revoked,
            has_function_privilege('jp2_runtime', p.oid, 'EXECUTE') AS runtime_execute
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = $1 AND p.proname = $2`,
    [effect.schema, effect.name],
  );
  const grant = grants.rows[0];
  if (grant?.runtime_execute !== true) {
    throw new Error(`Pending migration ${migrationName}: routine ${effect.schema}.${effect.name} must grant EXECUTE to jp2_runtime`);
  }
  if (grant?.public_execute_revoked !== true) {
    throw new Error(`Pending migration ${migrationName}: routine ${effect.schema}.${effect.name} must revoke EXECUTE from PUBLIC`);
  }
}

function repositoryRoot(): string {
  let dir = packageRoot();
  for (let depth = 0; depth < 10; depth++) {
    if (existsSync(path.join(dir, 'packages', 'database', 'prisma', 'schema.prisma'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('Could not locate the repository root from packages/database');
}

/**
 * The run that pipes the real migrations to the real database. It is injectable
 * so tests (and the future controlled-migration script) can drive the same
 * guard logic through the same code path.
 */
export async function defaultApplyMigrations(
  adminUrl: string,
  workspaceRoot: string,
): Promise<void> {
  const script = path.join(workspaceRoot, 'scripts', 'prisma-offline.mjs');
  const child = spawn(process.execPath, [script, 'migrate', 'deploy'], {
    cwd: workspaceRoot,
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: adminUrl, PRISMA_OFFLINE_STRICT: '1' },
  });
  const code = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (value, signal) => (signal ? reject(new Error(`Command terminated by ${signal}`)) : resolve(value ?? 1)));
  });
  if (code !== 0) throw new Error(`prisma migrate deploy failed with exit code ${code}`);
}

/**
 * Runs the controlled migration flow: classify, validate impact, apply only
 * the genuinely pending migrations, and verify the effects actually present.
 * Calls are safe to repeat — an already-current database is returned unchanged,
 * never re-applied.
 */
export async function runControlledMigration(options: {
  adminUrl: string;
  workspaceRoot?: string;
  applyMigrations?: (adminUrl: string, workspaceRoot: string) => Promise<void>;
}): Promise<{
  status: 'applied' | 'already_current';
  pending: string[];
  applied: string[];
}> {
  const root = options.workspaceRoot ?? repositoryRoot();
  const inventory = await loadSchemaInventory();

  const client = new Client({ connectionString: options.adminUrl });
  await client.connect();
  try {
    const objects = await readSchemaObjects(client);
    // Empty database: no application schema exists, so there is no history
    // table to read — the legacy dedicated bootstrap remains the right tool.
    if (objects.length === 0) {
      throw new Error(
        'The existing database is empty; the legacy dedicated bootstrap (scripts/render/bootstrap.mjs) remains the right tool. '
        + 'The controlled migration flow only applies the known pending migrations to an existing database.',
      );
    }
    const historyRows = await readMigrationHistory(client);
    const verdict = evaluateMigrationState({ objects, historyRows, inventory });
    if (verdict.kind === 'rejected') throw new Error(verdict.reason);
    if (verdict.kind === 'empty') throw new Error('Unexpected empty verdict: schema objects exist but empty was classified');
    if (verdict.kind === 'already_current') {
      return { status: 'already_current', pending: [], applied: [...verdict.applied] };
    }

    const pending = [...verdict.pending];
    await validatePendingImpact(client, pending);

    const apply = options.applyMigrations ?? defaultApplyMigrations;
    await apply(options.adminUrl, root);

    await verifyAppliedMigrations(client, pending, inventory);
    return { status: 'applied', pending, applied: [...verdict.applied, ...pending] };
  } finally {
    await client.end().catch(() => {});
  }
}
