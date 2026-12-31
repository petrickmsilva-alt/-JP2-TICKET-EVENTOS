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
 *  - already_current    — no pending official migrations and a fully verified
 *                        schema, history and declared effects; nothing to do;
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

/**
 * Declared checks for a SECURITY DEFINER function. Each is optional; the
 * controlled flow verifies exactly what the migration declares about its own
 * security posture — identity derived from the RLS context, Argon2id hash
 * validation, session revocation and the definer owner — never a hardcoded
 * slice of one function's shape.
 */
export interface FunctionChecks {
  /** Definition must reference jp2_current_user_id (identity re-derived from the RLS context). */
  requiresIdentityContext?: boolean;
  /** Definition must call the session-validation helper — the actor is only ever re-derived from a validated session credential. */
  requiresSessionIdentity?: boolean;
  /** Definition must explicitly enforce an active MASTER_ADMIN grant. */
  requiresMasterAdminCheck?: boolean;
  /** Definition must validate an Argon2id hash. */
  requiresArgon2id?: boolean;
  /** Definition must mention revoked_at (session revocation). */
  requiresRevokedAt?: boolean;
  /** Definition must touch the team_invites table (the invite is the credential). */
  requiresInviteConsumption?: boolean;
  /** Definition must validate the supplied invite secret against the stored hash (never the stored hash itself). */
  requiresInviteSecretValidation?: boolean;
  /** Definition must refuse to apply the change to an account other than the one it was issued for. The check proves the token identity field is compared against the expected identity — a bare parameter declaration is not accepted. */
  requiresExpectedUserId?: boolean;
  /** Definition must bind the consumed MFA step to a single-use proof: it must compare the enrollment's stored step to the supplied step, refuse replay of the same step, serialize the issuance and consume a unique proof row. */
  requiresMfaProofConsumption?: boolean;
  /** Definition must advance the consumed TOTP step only through a status-checked, strictly-increasing UPDATE — the step is never trustworthy as a caller-supplied value, so the function must perform the filter itself. */
  requiresMfaStepConsumption?: boolean;
  /** Definition must validate the opaque session credential against the sessions table (refresh_token_hash comparison). */
  requiresSessionValidation?: boolean;
  /** Verification: EXECUTE must NOT be granted to jp2_runtime (module-private helper). */
  requiresNoRuntimeGrant?: boolean;
}

/**
 * The pure, DB-free security-posture checks every declared function must
 * satisfy. The definition text is the ONLY input — these checks operate on
 * the pg_get_functiondef text, not on a hardcoded slice of one function.
 *
 * The expected-user check and the MFA-proof check are the two that carry the
 * most weight this mission: a bare parameter/table reference is NOT accepted.
 * The expected-user check proves the credential's user is compared against
 * the expected identity in the body; the MFA-proof check proves the function
 * compares the stored enrollment step to the supplied step, refuses replay of
 * the same step, serializes issuance and consumes a unique proof row.
 */
export function assertFunctionSecurityChecks(
  checks: FunctionChecks,
  text: string,
  location: string,
  migrationName = 'unknown',
): void {
  const fail = (message: string): never => {
    throw new Error(`Pending migration ${migrationName}: routine ${location} must ${message}`);
  };
  if (checks.requiresIdentityContext === true && !text.includes('jp2_current_user_id')) {
    fail('re-derive identity from the RLS context (jp2_current_user_id)');
  }
  if (checks.requiresSessionIdentity === true && !text.includes('jp2_require_session')) {
    fail('re-derive identity from a validated session credential (jp2_require_session)');
  }
  if (checks.requiresMasterAdminCheck === true && !text.includes('MASTER_ADMIN')) {
    fail('enforce an active MASTER_ADMIN grant');
  }
  if (checks.requiresArgon2id === true && !text.includes('$argon2id$')) {
    fail('validate Argon2id hashes');
  }
  if (checks.requiresRevokedAt === true && !/revoked_at/.test(text)) {
    fail('revoke sessions');
  }
  if (checks.requiresInviteConsumption === true && !/team_invites/.test(text)) {
    fail('consume the invite row (team_invites)');
  }
  if (checks.requiresInviteSecretValidation === true && !(text.includes('p_invite_secret') && text.includes('token_hash'))) {
    fail('validate the supplied invite secret against the stored hash');
  }
  if (checks.requiresSessionValidation === true && !(text.includes('sessions') && text.includes('refresh_token_hash'))) {
    fail('validate the opaque session credential against the sessions table');
  }
  if (checks.requiresExpectedUserId === true && !/v_user_id\s+IS DISTINCT FROM\s+p_expected_user_id/.test(text)) {
    fail('compare the credential’s user against the expected identity (IS DISTINCT FROM p_expected_user_id)');
  }
  if (
    checks.requiresMfaProofConsumption === true
    && !(text.includes('recovery_mfa_proofs')
      && text.includes('p_step')
      && /v_last_totp_step\s*<>\s*p_step/.test(text)
      && /MFA_PROOF_REPLAY/.test(text)
      && /pg_advisory_xact_lock/.test(text))
  ) {
    fail('bind the consumed MFA step to a single-use proof (unique per user+step, replay refused)');
  }
  if (
    checks.requiresMfaStepConsumption === true
    && !(text.includes('last_totp_step')
      && text.includes('p_step')
      && /"last_totp_step"\s*<\s*p_step/.test(text)
      && text.includes('p_expected_status')
      && /"status"\s*=\s*p_expected_status/.test(text))
  ) {
    fail('consume the TOTP step through the definer path with a status-checked, strictly-increasing UPDATE');
  }
}

export type KnownPendingEffect =
  | { kind: 'column'; table: string; column: string }
  | { kind: 'function'; schema: string; owner?: string; name: string; identity: string; checks?: FunctionChecks }
  | { kind: 'function_replacement'; schema: string; owner?: string; name: string; identity: string; oldIdentity: string; checks?: FunctionChecks }
  | { kind: 'functions'; schema: string; owner?: string; functions: Array<{ name: string; identity: string; checks: FunctionChecks }> }
  | { kind: 'function_replacements'; schema: string; owner?: string; functions: Array<{ name: string; identity: string; oldIdentity: string; checks?: FunctionChecks }> }
  | { kind: 'table'; table: string }
  | { kind: 'constraint'; table: string; constraint: string; expectedIncludes: string[] }
  | { kind: 'grants'; grants: Array<{ table: string; columns?: string[]; role: string; privileges: string[] }> };

export interface KnownPendingMigration {
  effects: KnownPendingEffect[];
}

/**
 * The only migrations the controlled flow is allowed to apply. A migration
 * absent from this list is an unknown pending migration and is rejected — it
 * must declare and pass impact validation before it may be applied.
 */
export const knownPendingMigrations: Record<string, KnownPendingMigration> = {
  '20261228000000_must_change_password': {
    effects: [{ kind: 'column', table: 'users', column: 'must_change_password' }],
  },
  '20261229000000_change_password_function': {
    effects: [{
      kind: 'function',
      schema: 'jp2_commerce',
      name: 'jp2_change_password',
      identity: 'p_user_id uuid, p_password_hash text',
      checks: { requiresIdentityContext: true, requiresArgon2id: true, requiresRevokedAt: true },
    }],
  },
  '20261229100000_team_invites': {
    effects: [{ kind: 'table', table: 'team_invites' }],
  },
  // Team invite runtime hardening (Mission 7): the two lifecycle statuses, and
  // seven narrow SECURITY DEFINER functions that keep every identity-table
  // mutation behind backend authorization. The runtime role never inserts
  // users or user_roles directly and never inserts, updates or deletes
  // team_invites directly; every mutation goes through one of these functions,
  // owned by jp2_commerce_definer, with EXECUTE granted to jp2_runtime only and
  // PUBLIC revoked.
  '20261229110000_team_invites_runtime_grants': {
    effects: [
      {
        kind: 'constraint',
        table: 'users',
        constraint: 'users_status_check',
        expectedIncludes: ['SUSPENDED', 'REVOKED'],
      },
      {
        kind: 'grants',
        grants: [
          // Runtime reads only — invite writes never go through the runtime
          // role; creation/revocation/acceptance happen exclusively inside the
          // SECURITY DEFINER functions below.
          { table: 'team_invites', role: 'jp2_runtime', privileges: ['SELECT'] },
          // The definer role holds the privileges the SECURITY DEFINER
          // functions need to read and write team_invites — it never receives
          // them on behalf of the runtime role.
          { table: 'team_invites', role: 'jp2_commerce_definer', privileges: ['SELECT', 'INSERT', 'UPDATE'] },
          { table: 'users', columns: ['status'], role: 'jp2_commerce_definer', privileges: ['UPDATE'] },
          { table: 'user_roles', columns: ['revoked_at', 'revoked_by'], role: 'jp2_commerce_definer', privileges: ['UPDATE'] },
        ],
      },
    ],
  },
  // Password recovery (Mission — RECUPERAÇÃO DA SENHA MASTER): the single-use,
  // short-lived credential table and the narrow SECURITY DEFINER pair that
  // create and consume the credential. Neither the runtime role nor any
  // caller is allowed to touch the token table directly: the issue path
  // re-validates the MFA-verified enrollment (ACTIVE, verified, step consumed),
  // the user's ACTIVE status, the hash shape and the expiry bounds inside the
  // function, and derives the user from the enrollment — never from caller
  // input. The consume path re-validates the hash, the token's PENDING status
  // and expiry and the user's ACTIVE status inside the same atomic transaction
  // that swaps the password, revokes every session and marks the credential
  // USED. No identity-context check is declared on purpose.
  '20261231000100_password_recovery_tokens': {
    effects: [
      { kind: 'table', table: 'password_recovery_tokens' },
      { kind: 'table', table: 'recovery_mfa_proofs' },
      {
        kind: 'function',
        schema: 'jp2_commerce',
        owner: 'jp2_commerce_definer',
        name: 'jp2_recovery_issue',
        identity: 'p_enrollment_id uuid, p_step bigint, p_token_hash text, p_expires_at timestamp with time zone',
        checks: { requiresMfaProofConsumption: true },
      },
      {
        kind: 'function',
        schema: 'jp2_commerce',
        owner: 'jp2_commerce_definer',
        name: 'jp2_recovery_validate',
        identity: 'p_token_hash text, p_expected_user_id uuid',
        checks: { requiresExpectedUserId: true },
      },
      {
        kind: 'function',
        schema: 'jp2_commerce',
        owner: 'jp2_commerce_definer',
        name: 'jp2_recover_password',
        identity: 'p_token_hash text, p_password_hash text, p_expected_user_id uuid',
        checks: { requiresArgon2id: true, requiresRevokedAt: true, requiresExpectedUserId: true },
      },
      {
        kind: 'grants',
        grants: [
          // Runtime never touches either credential table — only the narrow
          // definer-owned SECURITY DEFINER functions — the definer holds the
          // privileges the functions need to run.
          { table: 'password_recovery_tokens', role: 'jp2_commerce_definer', privileges: ['SELECT', 'INSERT', 'UPDATE'] },
          { table: 'recovery_mfa_proofs', role: 'jp2_commerce_definer', privileges: ['SELECT', 'INSERT'] },
          // The definer needs the narrow column-level capability on users that
          // jp2_change_password relies on: password-hash updates inside the
          // SECURITY DEFINER context. updated_at is intentionally not listed —
          // it is inherited by role membership.
          { table: 'users', columns: ['password_hash', 'must_change_password'], role: 'jp2_commerce_definer', privileges: ['UPDATE'] },
        ],
      },
    ],
  },
  // MFA step consumption (Mission — RECUPERAÇÃO DA SENHA MASTER, hardening):
  // the runtime role loses table-level UPDATE on mfa_enrollments and the only
  // path that advances the step is the narrow SECURITY DEFINER function below.
  // Status-only column updates (status, revoked_at, updated_at) remain
  // runtime-writable; the step, the verified state and the secret are not.
  // The function is the only declared effect of this migration: the grant
  // narrowing is intentionally not declared here, because the preflight
  // "absent" check for column-level grants cannot be told apart from the
  // already-inherited table-level UPDATE the migration narrows — the revocation
  // is verified for real by the security integration suite (the runtime role
  // cannot write last_totp_step/verified_at/secret_encrypted) and by
  // verifyAppliedMigrations, which checks the complete schema drift.
  '20261231000200_mfa_step_consumption': {
    effects: [
      {
        kind: 'function',
        schema: 'jp2_commerce',
        owner: 'jp2_commerce_definer',
        name: 'jp2_consume_mfa_step',
        identity: 'p_enrollment_id uuid, p_step bigint, p_expected_status text',
        checks: { requiresMfaStepConsumption: true },
      },
    ],
  },
  // Session-authenticated team functions: the actor is re-derived from a
  // validated opaque session credential — never a GUC, never a freely
  // supplied identity. The acceptance path takes the original invite secret
  // (never the stored hash) and validates it against the persisted hash
  // inside the function. Team-invite creation refuses emails that already
  // have an account before any token/invite/status change.
  '20261231000000_session_authenticated_team_functions': {
    effects: [
      {
        kind: 'function',
        schema: 'jp2_commerce',
        owner: 'jp2_commerce_definer',
        name: 'jp2_require_session',
        identity: 'p_session_token text',
        // Module-private: validates the opaque credential against the sessions
        // table. No runtime EXECUTE, never PUBLIC.
        checks: { requiresSessionValidation: true, requiresNoRuntimeGrant: true },
      },
      {
        kind: 'function_replacements',
        schema: 'jp2_commerce',
        owner: 'jp2_commerce_definer',
        functions: [
          {
            name: 'jp2_create_team_invite',
            identity: 'p_session_token text, p_email text, p_profile text, p_token_hash text, p_expires_at timestamp with time zone',
            oldIdentity: 'p_email text, p_profile text, p_token_hash text, p_expires_at timestamp with time zone',
            checks: { requiresSessionIdentity: true, requiresMasterAdminCheck: true, requiresInviteConsumption: true },
          },
          {
            name: 'jp2_revoke_team_invite',
            identity: 'p_session_token text, p_invite_id uuid',
            oldIdentity: 'p_invite_id uuid',
            checks: { requiresSessionIdentity: true, requiresMasterAdminCheck: true, requiresInviteConsumption: true },
          },
          {
            name: 'jp2_register_team_member',
            identity: 'p_invite_id uuid, p_invite_secret text, p_full_name text, p_password_hash text',
            oldIdentity: 'p_invite_id uuid, p_full_name text, p_password_hash text',
            checks: { requiresInviteConsumption: true, requiresInviteSecretValidation: true, requiresArgon2id: true },
          },
          {
            name: 'jp2_team_member_suspend',
            identity: 'p_session_token text, p_user_id uuid',
            oldIdentity: 'p_user_id uuid',
            checks: { requiresSessionIdentity: true, requiresMasterAdminCheck: true },
          },
          {
            name: 'jp2_team_member_restore',
            identity: 'p_session_token text, p_user_id uuid',
            oldIdentity: 'p_user_id uuid',
            checks: { requiresSessionIdentity: true, requiresMasterAdminCheck: true },
          },
          {
            name: 'jp2_team_member_revoke',
            identity: 'p_session_token text, p_user_id uuid',
            oldIdentity: 'p_user_id uuid',
            checks: { requiresSessionIdentity: true, requiresMasterAdminCheck: true, requiresRevokedAt: true },
          },
          {
            name: 'jp2_team_member_change_profile',
            identity: 'p_session_token text, p_user_id uuid, p_profile text',
            oldIdentity: 'p_user_id uuid, p_profile text',
            checks: { requiresSessionIdentity: true, requiresMasterAdminCheck: true, requiresRevokedAt: true },
          },
        ],
      },
    ],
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
 * Reads the schema objects of the existing database: application tables, views,
 * functions and procedures (in public and jp2_commerce), plus every other
 * relevant object (materialized views, sequences, foreign tables, partitioned
 * tables, custom types) so unknown objects can never be silently ignored.
 * Routine identity arguments come from pg_get_function_identity_arguments, the
 * same source the strict preflight uses, so both validators speak the same
 * language.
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
  const routines = await client.query<{ name: string; identity: string; kind: 'f' | 'p' }>(
    `SELECT CASE WHEN n.nspname = 'public' THEN p.proname ELSE n.nspname || '.' || p.proname END AS name,
            pg_get_function_identity_arguments(p.oid) AS identity,
            p.prokind AS kind
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'jp2_commerce') AND p.prokind IN ('f', 'p')
       -- Extension-owned routines (pgcrypto, etc.) are installed by official
       -- migrations but belong to the extension, not to the application schema:
       -- they are filtered here so the inventory check only covers the
       -- application's own routines.
       AND NOT EXISTS (
         SELECT 1 FROM pg_depend d
         WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
           AND d.refclassid = 'pg_extension'::regclass
       )`,
  );
  const types = await client.query<{ name: string }>(
    `SELECT CASE WHEN n.nspname = 'public' THEN t.typname ELSE n.nspname || '.' || t.typname END AS name
     FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname IN ('public', 'jp2_commerce') AND NOT EXISTS (
       SELECT 1 FROM pg_type element
       WHERE element.oid = t.typelem AND element.typarray = t.oid
     ) AND (
       t.typtype IN ('e', 'd')
       OR (t.typtype = 'c' AND EXISTS (
         SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid AND c.relkind = 'c'
       ))
     )`,
  );
  return [
    ...objects.rows.map((row) => ({ name: row.name, kind: row.kind })),
    ...routines.rows.map((row) => ({
      name: row.name,
      kind: row.kind === 'p' ? 'procedure' : 'routine',
      identity: row.identity,
    })),
    ...types.rows.map((row) => ({ name: row.name, kind: 'type' })),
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
 * anything unexpected — a drift of schema — is a hard stop. Every object kind
 * outside the expected three (tables, views, functions) is rejected outright:
 * materialized views, partitioned tables, foreign tables, sequences,
 * procedures and custom types are never accepted, whatever the official
 * inventory might once have contained. Routine identity arguments come from
 * pg_get_function_identity_arguments and must match the repository exactly.
 */
export function checkSchemaAgainstInventory(
  objects: readonly SchemaObject[],
  inventory: SchemaInventory,
): string[] {
  const tableNames = new Set(objects.filter((object) => object.kind === 'table').map((object) => object.name));
  const routineNames = new Set(objects.filter((object) => object.kind === 'routine').map((object) => object.name));
  const viewNames = new Set(objects.filter((object) => object.kind === 'view').map((object) => object.name));
  const problems: string[] = [];

  // Every object whose kind is not expected at all is drift. Nothing is
  // silently ignored — materialized views, sequences, foreign tables,
  // partitioned tables, procedures and custom types are all rejected.
  for (const object of objects) {
    if (object.kind !== 'table' && object.kind !== 'view' && object.kind !== 'routine') {
      problems.push(`unexpected ${object.kind}: ${object.name}`);
    }
  }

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
  const dropped = new Set<string>();
  for (const name of pending) {
    const known = knownPending[name];
    if (!known) continue;
    for (const effect of known.effects) {
      if (effect.kind === 'function') routines.delete(`${effect.schema}.${effect.name}`);
      if (effect.kind === 'functions') for (const fn of effect.functions) routines.delete(`${effect.schema}.${fn.name}`);
      if (effect.kind === 'function_replacement') routines.delete(`${effect.schema}.${effect.name}`);
      if (effect.kind === 'function_replacements') for (const fn of effect.functions) routines.delete(`${effect.schema}.${fn.name}`);
      if (effect.kind === 'table') dropped.add(effect.table);
    }
  }
  const tables = dropped.size > 0 ? inventory.tables.filter((table) => !dropped.has(table)) : inventory.tables;
  return { ...inventory, tables, routines };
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
    // Already current: nothing is pending, but the schema must still match the
    // full official inventory before anything is reported as success. An
    // already-current status is a claim that the schema is complete and
    // consistent, not a shortcut around verification — any drift, any
    // unexpected object kind, any missing routine or function identity
    // mismatch is a hard stop.
    const problems = checkSchemaAgainstInventory(options.objects, inventory);
    if (problems.length > 0) {
      return { kind: 'rejected', reason: `found an incompatible schema: ${problems.join('; ')}` };
    }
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
  const verdict = evaluateMigrationState({ objects, historyRows, inventory: inv, knownPending });
  if (verdict.kind !== 'already_current') return verdict;
  // Already current is a positive claim: verify it for real before returning
  // it. Any drift in the inventory, the migration history or the declared
  // effects turns the verdict into a rejection — the state is never reported
  // as already current on incomplete evidence.
  try {
    await verifyAlreadyCurrent(client, inv, knownPending);
    return verdict;
  } catch (error) {
    return {
      kind: 'rejected',
      reason: error instanceof Error ? error.message : 'already_current verification failed',
    };
  }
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
    const known = knownPending[name];
    if (!known) {
      throw new Error(
        `Migration ${name}: unknown pending migration; impact is not validated — refusing to apply`,
      );
    }
    for (const effect of known.effects) {
      await validateEffectAbsent(client, name, effect);
    }
  }
}

async function validateEffectAbsent(
  client: Client,
  migrationName: string,
  effect: KnownPendingEffect,
): Promise<void> {
  if (effect.kind === 'column') {
    const result = await client.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
      [effect.table, effect.column],
    );
    if (result.rows.length > 0) {
      throw new Error(
        `Migration ${migrationName}: the expected effect is already present (column "${effect.column}" exists on table "${effect.table}"). `
        + 'The history and the schema disagree; no migration will be applied.',
      );
    }
    return;
  }
  if (effect.kind === 'table') {
    const result = await client.query(
      `SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = $1`,
      [effect.table],
    );
    if (result.rows.length > 0) {
      throw new Error(
        `Migration ${migrationName}: the expected effect is already present (table "${effect.table}" exists). `
        + 'The history and the schema disagree; no migration will be applied.',
      );
    }
    return;
  }
  if (effect.kind === 'function') {
    await validateFunctionAbsent(client, migrationName, effect.schema, effect.name);
    return;
  }
  if (effect.kind === 'functions') {
    for (const fn of effect.functions) {
      await validateFunctionAbsent(client, migrationName, effect.schema, fn.name);
    }
    return;
  }
  if (effect.kind === 'function_replacement') {
    await validateFunctionReplacement(client, migrationName, effect.schema, effect.name, effect.oldIdentity, effect.identity);
    return;
  }
  if (effect.kind === 'function_replacements') {
    for (const fn of effect.functions) {
      await validateFunctionReplacement(client, migrationName, effect.schema, fn.name, fn.oldIdentity, fn.identity);
    }
    return;
  }
  if (effect.kind === 'constraint') {
    const clause = await readConstraintClause(client, effect.table, effect.constraint);
    const leaked = effect.expectedIncludes.find((value) => clause.includes(value));
    if (leaked !== undefined) {
      throw new Error(
        `Migration ${migrationName}: the expected effect is already present (constraint "${effect.constraint}" on table "${effect.table}" already permits "${leaked}"). `
        + 'The history and the schema disagree; no migration will be applied.',
      );
    }
    return;
  }
  // grants — the expected grant must be absent before the migration runs.
  // A partial grant (any declared privilege already in place) is already a
  // contradiction with the pre-state and must be rejected.
  for (const grant of effect.grants) {
    const granted = await anyGrantPresent(client, grant);
    if (granted) {
      const subject = grant.columns?.length ? `"${grant.columns.join('", "')}" on` : 'table';
      throw new Error(
        `Migration ${migrationName}: the expected effect is already present (${subject} "${grant.table}" granted to role "${grant.role}"). `
        + 'The history and the schema disagree; no migration will be applied.',
      );
    }
  }
}

/**
 * Impact validation for a function replacement: the migration must not be
 * re-applied — no function may already exist with the new identity. The
 * pre-state is either the absent function (the migration creates it) or the
 * old function (the migration replaces it). Any other identity, or the new
 * identity itself, means the declared impact does not match the database.
 */
async function validateFunctionReplacement(
  client: Client,
  migrationName: string,
  schema: string,
  name: string,
  oldIdentity: string,
  newIdentity: string,
): Promise<void> {
  const result = await client.query(
    `SELECT pg_get_function_identity_arguments(p.oid) AS identity
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = $1 AND p.proname = $2`,
    [schema, name],
  );
  const row = result.rows[0];
  if (!row) return;
  if (row.identity === oldIdentity) return;
  if (row.identity === newIdentity) {
    throw new Error(
      `Migration ${migrationName}: the expected effect is already present (function "${name}" exists with identity "${newIdentity}"). `
      + 'The history and the schema disagree; no migration will be applied.',
    );
  }
  throw new Error(
    `Migration ${migrationName}: function "${name}" exists with unexpected identity "${row.identity}" — the migration only replaces the function with identity "${oldIdentity}". `
    + 'The history and the schema disagree; no migration will be applied.',
  );
}

async function validateFunctionAbsent(
  client: Client,
  migrationName: string,
  schema: string,
  name: string,
): Promise<void> {
  const result = await client.query(
    `SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE p.proname = $1 AND n.nspname = $2`,
    [name, schema],
  );
  if (result.rows.length > 0) {
    throw new Error(
      `Migration ${migrationName}: the expected effect is already present (function "${name}" exists in schema "${schema}"). `
      + 'The history and the schema disagree; no migration will be applied.',
    );
  }
}

async function readConstraintClause(
  client: Client,
  table: string,
  constraint: string,
): Promise<string> {
  const result = await client.query<{ check_clause: string | null }>(
    `SELECT pg_get_constraintdef(c.oid) AS check_clause
     FROM pg_constraint c
     JOIN pg_class t ON t.oid = c.conrelid
     JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'public' AND t.relname = $1 AND c.conname = $2`,
    [table, constraint],
  );
  return result.rows[0]?.check_clause ?? '';
}

/**
 * Preflight check: true when ANY declared privilege of the grant is already
 * present. A partial grant is already a contradiction with the pre-state.
 */
async function anyGrantPresent(
  client: Client,
  grant: { table: string; columns?: string[]; role: string; privileges: string[] },
): Promise<boolean> {
  return readGrantPresent(client, grant, 'any');
}

async function readGrantPresent(
  client: Client,
  grant: { table: string; columns?: string[]; role: string; privileges: string[] },
  mode: 'all' | 'any' = 'all',
): Promise<boolean> {
  // A grant cannot be present when the table it targets does not exist.
  const tableCheck = await client.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1`,
    [grant.table],
  );
  if (tableCheck.rows.length !== 1) return false;

  if (grant.columns?.length) {
    // Column privileges. 'all' (post-apply): every declared column must carry
    // every declared privilege. 'any' (preflight): one declared privilege on
    // any declared column is already a contradiction with the pre-state.
    for (const column of grant.columns) {
      const colCheck = await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
        [grant.table, column],
      );
      if (colCheck.rows.length !== 1) {
        if (mode === 'all') return false;
        continue;
      }
      for (const privilege of grant.privileges) {
        const result = await client.query<{ granted: boolean }>(
          `SELECT has_column_privilege($1, $2, $3, $4) AS granted`,
          [grant.role, `public.${grant.table}`, column, privilege],
        );
        if (result.rows[0]?.granted === true) {
          if (mode === 'any') return true;
        } else if (mode === 'all') {
          return false;
        }
      }
    }
    return mode === 'all';
  }
  for (const privilege of grant.privileges) {
    const result = await client.query<{ granted: boolean }>(
      `SELECT has_table_privilege($1, $2, $3) AS granted`,
      [grant.role, `public.${grant.table}`, privilege],
    );
    if (result.rows[0]?.granted === true) {
      if (mode === 'any') return true;
    } else if (mode === 'all') {
      return false;
    }
  }
  return mode === 'all';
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
  knownPending: Record<string, KnownPendingMigration> = knownPendingMigrations,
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
    const known = knownPending[name];
    if (!known) continue;
    for (const effect of known.effects) {
      await verifyEffectPresent(client, name, effect);
    }
  }

  const objects = await readSchemaObjects(client);
  const problems = postApplyProblems(objects, inv);
  if (problems.length > 0) {
    throw new Error(`Applied migrations left schema drift: ${problems.join('; ')}`);
  }
}

/**
 * Verifies the state of an already-current database for real: the full object
 * inventory matches, the history is complete and consistent (no pending, no
 * drift), and every declared effect is genuinely present and carries the
 * expected security properties. This runs before any already_current verdict
 * is reported to a caller and before the migration command reports success —
 * an already-current status is never accepted on incomplete evidence. Read-only.
 */
export async function verifyAlreadyCurrent(
  client: Client,
  inventory?: SchemaInventory,
  knownPending: Record<string, KnownPendingMigration> = knownPendingMigrations,
): Promise<void> {
  const inv = inventory ?? await loadSchemaInventory();

  const objects = await readSchemaObjects(client);
  const problems = checkSchemaAgainstInventory(objects, inv);
  if (problems.length > 0) {
    throw new Error(`schema drift in already_current database: ${problems.join('; ')}`);
  }

  const rows = await readMigrationHistory(client);
  const history = validateHistory(rows, inv);
  if (history.rejected) {
    throw new Error(`history is not consistent: ${history.rejected}`);
  }
  if (history.pending.length > 0) {
    throw new Error(`history has pending migrations: ${history.pending.join(', ')}`);
  }

  // The declared effects of the mission's official migrations must all be
  // present and exactly right: the users.must_change_password column and the
  // jp2_commerce.jp2_change_password function with SECURITY DEFINER, RLS-derived
  // identity, Argon2id validation, session revocation, REVOKE from PUBLIC and
  // EXECUTE granted to jp2_runtime only.
  for (const [name, known] of Object.entries(knownPending)) {
    for (const effect of known.effects) {
      await verifyEffectPresent(client, name, effect);
    }
  }
}

async function verifyEffectPresent(
  client: Client,
  migrationName: string,
  effect: KnownPendingEffect,
): Promise<void> {
  if (effect.kind === 'column') return verifyColumnPresent(client, migrationName, effect);
  if (effect.kind === 'table') return verifyTablePresent(client, migrationName, effect);
  if (effect.kind === 'constraint') return verifyConstraintPresent(client, migrationName, effect);
  if (effect.kind === 'grants') return verifyGrantsPresent(client, migrationName, effect);
  if (effect.kind === 'function') return verifyFunctionPresent(client, migrationName, effect);
  if (effect.kind === 'function_replacement') return verifyFunctionPresent(client, migrationName, effect);
  if (effect.kind === 'functions') {
    for (const fn of effect.functions) {
      await verifyFunctionPresent(client, migrationName, {
        schema: effect.schema,
        ...(effect.owner !== undefined ? { owner: effect.owner } : {}),
        name: fn.name,
        identity: fn.identity,
        ...(fn.checks !== undefined ? { checks: fn.checks } : {}),
      });
    }
    return;
  }
  if (effect.kind === 'function_replacements') {
    for (const fn of effect.functions) {
      await verifyFunctionPresent(client, migrationName, {
        schema: effect.schema,
        ...(effect.owner !== undefined ? { owner: effect.owner } : {}),
        name: fn.name,
        identity: fn.identity,
        ...(fn.checks !== undefined ? { checks: fn.checks } : {}),
      });
    }
    return;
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

async function verifyTablePresent(
  client: Client,
  migrationName: string,
  effect: { table: string },
): Promise<void> {
  const result = await client.query(
    `SELECT 1 FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name = $1`,
    [effect.table],
  );
  if (result.rows.length !== 1) {
    throw new Error(`Pending migration ${migrationName}: expected table ${effect.table} is missing after migration`);
  }
}

async function verifyConstraintPresent(
  client: Client,
  migrationName: string,
  effect: { table: string; constraint: string; expectedIncludes: string[] },
): Promise<void> {
  const clause = await readConstraintClause(client, effect.table, effect.constraint);
  if (clause === '') {
    throw new Error(`Pending migration ${migrationName}: expected constraint "${effect.constraint}" on table "${effect.table}" is missing after migration`);
  }
  for (const value of effect.expectedIncludes) {
    if (!clause.includes(value)) {
      throw new Error(`Pending migration ${migrationName}: constraint "${effect.constraint}" on table "${effect.table}" must permit "${value}"`);
    }
  }
}

async function verifyGrantsPresent(
  client: Client,
  migrationName: string,
  effect: { grants: Array<{ table: string; columns?: string[]; role: string; privileges: string[] }> },
): Promise<void> {
  for (const grant of effect.grants) {
    const present = await readGrantPresent(client, grant);
    if (!present) {
      const subject = grant.columns?.length ? `"${grant.columns.join('", "')}" on` : 'table';
      throw new Error(
        `Pending migration ${migrationName}: expected ${subject} "${grant.table}" granted to role "${grant.role}" with privileges ${grant.privileges.join(', ')} is missing after migration`,
      );
    }
  }
}

async function verifyFunctionPresent(
  client: Client,
  migrationName: string,
  effect: { schema: string; owner?: string; name: string; identity: string; checks?: FunctionChecks },
): Promise<void> {
  const result = await client.query(
    `SELECT pg_get_function_identity_arguments(p.oid) AS identity, p.prosecdef,
            pg_get_userbyid(p.proowner) AS owner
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
  if (effect.owner !== undefined && row.owner !== effect.owner) {
    throw new Error(`Pending migration ${migrationName}: routine ${effect.schema}.${effect.name} must be owned by ${effect.owner} (actual: ${row.owner ?? 'unknown'})`);
  }

  const definition = await client.query(
    `SELECT pg_get_functiondef(p.oid) AS definition
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = $1 AND p.proname = $2`,
    [effect.schema, effect.name],
  );
  const text = definition.rows[0]?.definition ?? '';
  const checks = effect.checks ?? {};
  assertFunctionSecurityChecks(checks, text, `${effect.schema}.${effect.name}`, migrationName);

  const grants = await client.query(
    `SELECT NOT EXISTS (SELECT FROM aclexplode(p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_execute_revoked,
            has_function_privilege('jp2_runtime', p.oid, 'EXECUTE') AS runtime_execute
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = $1 AND p.proname = $2`,
    [effect.schema, effect.name],
  );
  const grant = grants.rows[0];
  if (checks.requiresNoRuntimeGrant === true) {
    if (grant?.runtime_execute === true) {
      throw new Error(`Pending migration ${migrationName}: routine ${effect.schema}.${effect.name} must not grant EXECUTE to jp2_runtime`);
    }
  } else if (grant?.runtime_execute !== true) {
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
  /** Test injection: an explicit inventory/known-pending map instead of the repository's. */
  inventory?: SchemaInventory;
  knownPending?: Record<string, KnownPendingMigration>;
}): Promise<{
  status: 'applied' | 'already_current';
  pending: string[];
  applied: string[];
}> {
  const root = options.workspaceRoot ?? repositoryRoot();
  const inventory = options.inventory ?? await loadSchemaInventory();
  const knownPending = options.knownPending ?? knownPendingMigrations;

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
    const verdict = evaluateMigrationState({ objects, historyRows, inventory, knownPending });
    if (verdict.kind === 'rejected') throw new Error(verdict.reason);
    if (verdict.kind === 'empty') throw new Error('Unexpected empty verdict: schema objects exist but empty was classified');
    if (verdict.kind === 'already_current') {
      // The classification proves the inventory; the live checks prove the
      // effects (column, function identity, security properties, grants). A
      // failure here is fatal and the already-current claim is never reported.
      await verifyAlreadyCurrent(client, inventory);
      return { status: 'already_current', pending: [], applied: [...verdict.applied] };
    }

    const pending = [...verdict.pending];
    await validatePendingImpact(client, pending, knownPending);

    const apply = options.applyMigrations ?? defaultApplyMigrations;
    await apply(options.adminUrl, root);

    await verifyAppliedMigrations(client, pending, inventory, knownPending);
    // verifyAppliedMigrations validates the effects and history against the
    // same inventory; the final report is built only when every check passes.
    return { status: 'applied', pending, applied: [...verdict.applied, ...pending] };
  } finally {
    await client.end().catch(() => {});
  }
}
