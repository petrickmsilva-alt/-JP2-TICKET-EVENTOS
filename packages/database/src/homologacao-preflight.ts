import { createHmac } from 'node:crypto';
import { Client } from 'pg';
import { initialPermissionCodes, permissionCatalog } from '@jp2/permissions';
import {
  legacyHomologacaoMasterEmail, legacyHomologacaoMasterName, homologacaoEventSlug, homologacaoEventTitle,
  homologacaoExpectedUsers, homologacaoMasterEmail, homologacaoOrganizerName,
} from './homologacao-config';
import { withDatabaseSsl } from './connection';
import { roleDefinitions, seedCategories } from './seed-catalog';
import { loadSchemaInventory, type SchemaInventory } from './schema-inventory';

// Residual homologação tables whose contents are validated by dedicated checks
// (identities, catalog, tenant history, audit trail). Everything else — every
// other table the schema maps — must be empty for a dedicated, homologação-safe
// database. The set is derived at runtime from the schema inventory, never from
// a hand-maintained list that can drift away from the real schema.
const expectedResidualTables = new Set([
  'users', 'roles', 'permissions', 'role_permissions', 'user_roles',
  'event_categories', 'organizers', 'organizer_contracts', 'venues', 'events',
  'event_revisions', 'audit_logs', 'homologacao_runtime_state',
]);

function businessTablesFor(inventory: SchemaInventory): string[] {
  return inventory.tables.filter((table) => !expectedResidualTables.has(table));
}
function expectedUsers(): Map<string, string> {
  const map = new Map<string, string>(homologacaoExpectedUsers().map((user) => [user.email, user.fullName]));
  const masterEmail = homologacaoMasterEmail();
  if (masterEmail !== legacyHomologacaoMasterEmail) {
    // The JP2 placeholder may still exist in a previously-deployed database:
    // tolerated so it can be retired during the same bootstrap, never provisioned.
    map.set(legacyHomologacaoMasterEmail, legacyHomologacaoMasterName);
  }
  return map;
}
const expectedRoles = new Set(roleDefinitions.map((role) => role.code));
const expectedPermissions = new Set(permissionCatalog.map((permission) => permission.code));
const expectedCategories = new Set(seedCategories.map(([code]) => code));
const expectedRolePermissions = new Set(roleDefinitions.flatMap((role) => {
  const codes = role.permissionCodes ?? initialPermissionCodes(role.profileType);
  return codes.map((permission) => `${role.code}\n${permission}`);
}));

interface SchemaObject { name: string; kind: string; identity?: string }
interface CountRow { table_name: string; count: number }
interface MarkerRow { fingerprint: string }

// --- Neon homologação target validation -----------------------------------
//
// The homologação is deployed against a single approved Neon project/branch.
// These checks run before any migration, seed, advisory lock or schema
// mutation: an empty database is not sufficient evidence of safety.
// All identity reads are SELECT-only and expose no connection strings,
// passwords or tokens. No DDL, INSERT, UPDATE, DELETE or migrations happen
// in this section.

export const neonExpectedAdminRole = 'neondb_owner';
export const neonExpectedRuntimeRole = 'jp2_runtime';
export const neonExpectedDatabase = 'neondb';

function neonConnectionUrl(raw: string, label: string): URL {
  if (!raw) throw new Error(`${label} connection string is required`);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${label} connection string must be a postgresql:// or postgres:// URL`);
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw new Error(`${label} connection string must use postgresql:// or postgres://`);
  }
  return url;
}

function assertNeonHostname(hostname: string, label: string): void {
  if (!hostname.endsWith('.neon.tech')) {
    throw new Error(`${label} connection host must be a Neon host ending in .neon.tech`);
  }
  if (hostname.includes('-pooler')) {
    throw new Error(`${label} connection must not use the Neon pooler host (-pooler); direct host is required`);
  }
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+\.neon\.tech$/i.test(hostname)) {
    throw new Error(`${label} connection host is not a valid Neon hostname`);
  }
}

function assertNeonDatabasePath(url: URL, label: string): void {
  const path = url.pathname.replace(/^\//, '');
  if (path !== neonExpectedDatabase) {
    throw new Error(`${label} connection must target database ${neonExpectedDatabase}`);
  }
}

function assertNeonUrlIdentity(url: URL, label: string, expectedUser: string): void {
  let user: string;
  try {
    user = decodeURIComponent(url.username);
  } catch {
    throw new Error(`${label} connection string has an invalid username`);
  }
  if (user !== expectedUser) {
    throw new Error(`${label} connection must authenticate as ${expectedUser}`);
  }
}

/**
 * Offline, fail-closed validation of the Neon target's URL and environment shape.
 * Performs no network access and is never a substitute for a live connectivity
 * check: it only proves the connection string points at the approved Neon
 * topology. Rejects any host, user, database or TLS mode outside the approved
 * Neon topology, before any schema change is allowed.
 */
export function assertNeonTargetUrlIdentity(
  adminConnectionString: string,
  runtimeConnectionString: string,
): void {
  const sslMode = process.env.DATABASE_SSL;
  if (sslMode !== 'verify-full') {
    throw new Error('DATABASE_SSL must be verify-full for the Neon-backed homologação');
  }

  const expectedHost = process.env.NEON_EXPECTED_HOST?.trim();
  if (!expectedHost) {
    throw new Error('NEON_EXPECTED_HOST is required for the Neon-backed homologação');
  }
  assertNeonHostname(expectedHost, 'NEON_EXPECTED_HOST');

  const adminUrl = neonConnectionUrl(adminConnectionString, 'Administrative');
  const runtimeUrl = neonConnectionUrl(runtimeConnectionString, 'Runtime');

  assertNeonHostname(adminUrl.hostname, 'Administrative');
  assertNeonHostname(runtimeUrl.hostname, 'Runtime');
  if (adminUrl.hostname !== expectedHost || runtimeUrl.hostname !== expectedHost) {
    throw new Error('Connection hostname does not match NEON_EXPECTED_HOST');
  }
  assertNeonDatabasePath(adminUrl, 'Administrative');
  assertNeonDatabasePath(runtimeUrl, 'Runtime');
  assertNeonUrlIdentity(adminUrl, 'Administrative', neonExpectedAdminRole);
  assertNeonUrlIdentity(runtimeUrl, 'Runtime', neonExpectedRuntimeRole);
}

/**
 * Resolves and reports the exact Neon target this homologação may touch.
 * Reads only SELECT queries and never claims an identity from anything else.
 * Rejects any host, user, database or TLS mode outside the approved Neon
 * topology, before any schema change is allowed.
 */
export async function assertNeonHomologacaoTarget(
  adminConnectionString: string,
  runtimeConnectionString: string,
): Promise<void> {
  assertNeonTargetUrlIdentity(adminConnectionString, runtimeConnectionString);

  const admin = new Client({ connectionString: withDatabaseSsl(adminConnectionString, 'verify-full') });
  const runtime = new Client({ connectionString: withDatabaseSsl(runtimeConnectionString, 'verify-full') });
  try {
    await admin.connect();
    await runtime.connect();
    const adminIdentity = await admin.query<{ database: string; user: string }>(
      'SELECT current_database() AS database, current_user AS "user"',
    );
    const runtimeIdentity = await runtime.query<{ database: string; user: string }>(
      'SELECT current_database() AS database, current_user AS "user"',
    );
    const adminResult = adminIdentity.rows[0];
    const runtimeResult = runtimeIdentity.rows[0];
    if (adminResult?.database !== neonExpectedDatabase) {
      throw new Error(`Administrative connection identified database ${adminResult?.database ?? '<unknown>'}, expected ${neonExpectedDatabase}`);
    }
    if (adminResult?.user !== neonExpectedAdminRole) {
      throw new Error(`Administrative connection identified user ${adminResult?.user ?? '<unknown>'}, expected ${neonExpectedAdminRole}`);
    }
    if (runtimeResult?.database !== neonExpectedDatabase) {
      throw new Error(`Runtime connection identified database ${runtimeResult?.database ?? '<unknown>'}, expected ${neonExpectedDatabase}`);
    }
    if (runtimeResult?.user !== neonExpectedRuntimeRole) {
      throw new Error(`Runtime connection identified user ${runtimeResult?.user ?? '<unknown>'}, expected ${neonExpectedRuntimeRole}`);
    }
  } finally {
    await Promise.all([runtime.end().catch(() => {}), admin.end().catch(() => {})]);
  }
}

function dedicatedHomologacaoDatabaseError(detail: string): Error {
  return new Error(
    `Homologação bootstrap requires a new, dedicated database; ${detail} `
    + 'No migration, seed or identity was changed. Use a new Neon PostgreSQL branch, not a shared/development database.',
  );
}

/** A keyed, non-reversible marker; knowledge of the fingerprint does not reveal the key. */
export function homologacaoDatabaseFingerprint(encryptionKey: string): string {
  const key = Buffer.from(encryptionKey, 'base64');
  if (key.length !== 32) throw new Error('AUTH_ENCRYPTION_KEY must decode to exactly 32 bytes');
  return createHmac('sha256', key).update('jp2-homologacao-database-v1').digest('hex');
}

async function withHomologacaoClients<T>(
  adminConnectionString: string,
  runtimeConnectionString: string,
  callback: (admin: Client, runtime: Client) => Promise<T>,
): Promise<T> {
  const admin = new Client({ connectionString: withDatabaseSsl(adminConnectionString) });
  const runtime = new Client({ connectionString: withDatabaseSsl(runtimeConnectionString) });
  try {
    await admin.connect();
    await runtime.connect();
    // SELECT policies for tenant/audit tables expose all rows only in this
    // explicit internal context. A zero count without it would be ambiguous.
    await runtime.query("SELECT set_config('app.is_internal', 'true', false)");
    await runtime.query("SELECT set_config('app.user_id', '', false)");
    await runtime.query("SELECT set_config('app.organizer_ids', '', false)");
    return await callback(admin, runtime);
  } finally {
    await Promise.all([runtime.end().catch(() => {}), admin.end().catch(() => {})]);
  }
}

async function readSchema(client: Client): Promise<SchemaObject[]> {
  const schemas = await client.query<{ schema_name: string }>(
    `SELECT schema_name FROM information_schema.schemata
     WHERE schema_name !~ '^pg_' AND schema_name <> 'information_schema'`,
  );
  const unexpectedSchemas = schemas.rows.map((row) => row.schema_name)
    .filter((schema) => !['public', 'jp2_commerce'].includes(schema));
  if (unexpectedSchemas.length > 0) {
    throw dedicatedHomologacaoDatabaseError(`found unexpected schema(s): ${unexpectedSchemas.join(', ')}`);
  }
  const objects = await client.query<SchemaObject>(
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
     WHERE n.nspname IN ('public', 'jp2_commerce') AND p.prokind IN ('f', 'p')`,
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
    ...objects.rows,
    ...routines.rows.map((row) => ({ ...row, kind: row.kind === 'p' ? 'procedure' : 'routine' })),
    ...types.rows.map((row) => ({ ...row, kind: 'type' })),
  ];
}

/**
 * Validates that the schema objects present in the database match the official
 * application schema — the same tables, views and routines that the repository's
 * migrations produce. Every object is checked against the derived inventory;
 * unknown, missing or partial objects are all loud errors.
 */
function assertCompleteSchema(objects: SchemaObject[], inventory: SchemaInventory): void {
  const tableNames = new Set(objects.filter((object) => object.kind === 'table').map((object) => object.name));
  const routineNames = new Set(objects.filter((object) => object.kind === 'routine').map((object) => object.name));
  const viewNames = new Set(objects.filter((object) => object.kind === 'view').map((object) => object.name));
  const expectedTables = new Set([...inventory.tables, '_prisma_migrations']);
  const expectedViews = new Set(inventory.views);
  const unexpected = objects.filter((object) => {
    if (object.kind === 'table') return !expectedTables.has(object.name);
    if (object.kind === 'view') return !expectedViews.has(object.name);
    if (object.kind === 'routine') return inventory.routines.get(object.name) !== object.identity;
    return true;
  });
  if (unexpected.length > 0) {
    throw dedicatedHomologacaoDatabaseError(
      `found unexpected object(s): ${unexpected.map((object) => (
        `${object.name}${object.identity ? `(${object.identity})` : ''} (${object.kind})`
      )).join(', ')}`,
    );
  }
  if (routineNames.size !== inventory.routines.size || [...inventory.routines.keys()].some((name) => !routineNames.has(name))) {
    throw dedicatedHomologacaoDatabaseError('found a partial or unknown application routine schema');
  }
  if (tableNames.size !== expectedTables.size || [...expectedTables].some((table) => !tableNames.has(table))) {
    throw dedicatedHomologacaoDatabaseError('found a partial or unknown application schema');
  }
  if (viewNames.size !== expectedViews.size || [...expectedViews].some((view) => !viewNames.has(view))) {
    throw dedicatedHomologacaoDatabaseError('found a partial or unknown application view schema');
  }
}

interface MigrationHistoryRow { migration_name: string; finished_at: string | null; rolled_back_at: string | null }

/**
 * Validates the migration history table: every recorded migration must be an
 * official repository migration, completed and never rolled back, and (in
 * post-migration calls) every official migration must be recorded as applied.
 */
async function assertMigrationHistory(
  client: Client,
  inventory: SchemaInventory,
  { requireAllApplied }: { requireAllApplied: boolean },
): Promise<void> {
  const result = await client.query<MigrationHistoryRow>(
    'SELECT migration_name, finished_at, rolled_back_at FROM public._prisma_migrations',
  );
  const known = new Set(inventory.migrationNames);
  const applied = new Set<string>();
  for (const row of result.rows) {
    if (!known.has(row.migration_name)) {
      throw dedicatedHomologacaoDatabaseError(`found a non-official migration in the history: ${row.migration_name}`);
    }
    if (row.finished_at === null) {
      throw dedicatedHomologacaoDatabaseError(`found an incomplete migration in the history: ${row.migration_name}`);
    }
    if (row.rolled_back_at !== null) {
      throw dedicatedHomologacaoDatabaseError(`found a rolled-back migration in the history: ${row.migration_name}`);
    }
    applied.add(row.migration_name);
  }
  if (requireAllApplied) {
    const missing = inventory.migrationNames.filter((name) => !applied.has(name));
    if (missing.length > 0) {
      throw dedicatedHomologacaoDatabaseError(`found unapplied official migration(s): ${missing.join(', ')}`);
    }
  }
}

async function assertNoRows(client: Client, tables: readonly string[], detail: string): Promise<void> {
  if (tables.length === 0) return;
  const sql = tables.map((table) => (
    `SELECT '${table}' AS table_name, count(*)::int AS count FROM public."${table}"`
  )).join('\nUNION ALL\n');
  const result = await client.query<CountRow>(sql);
  const nonEmpty = result.rows.filter((row) => row.count !== 0).map((row) => row.table_name);
  if (nonEmpty.length > 0) throw dedicatedHomologacaoDatabaseError(`${detail}: ${nonEmpty.join(', ')}`);
}

async function assertNoApplicationRows(
  client: Client,
  tables: readonly string[],
  detail: string,
): Promise<void> {
  await assertNoRows(client, tables.filter((table) => table !== 'idempotency_keys'), detail);
  if (!tables.includes('idempotency_keys')) return;
  // This table's SELECT policy is own-principal only even for internal context.
  // Users are restricted to the four identidades da homologação and FK prevents other principals.
  const users = await client.query<{ id: string }>('SELECT id FROM public.users');
  try {
    for (const user of users.rows) {
      await client.query("SELECT set_config('app.user_id', $1, false)", [user.id]);
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM public.idempotency_keys',
      );
      if (result.rows[0]?.count !== 0) {
        throw dedicatedHomologacaoDatabaseError(`${detail}: idempotency_keys`);
      }
    }
  } finally {
    await client.query("SELECT set_config('app.user_id', '', false)").catch(() => {});
  }
}

async function assertKnownCodes(
  client: Client,
  table: 'roles' | 'permissions' | 'event_categories',
  expected: ReadonlySet<string>,
): Promise<void> {
  const result = await client.query<{ code: string }>(`SELECT code FROM public."${table}"`);
  if (result.rows.some((row) => !expected.has(row.code))) {
    throw dedicatedHomologacaoDatabaseError(`found unexpected catalog entries in ${table}`);
  }
}

function assertMarker(rows: MarkerRow[], fingerprint: string): void {
  if (rows.length !== 1 || rows[0]?.fingerprint !== fingerprint) {
    throw dedicatedHomologacaoDatabaseError('found a missing, duplicate or mismatched homologação database marker');
  }
}

async function readMarker(client: Client): Promise<MarkerRow[]> {
  const result = await client.query<MarkerRow>(
    'SELECT key_fingerprint AS fingerprint FROM public.homologacao_runtime_state',
  );
  return result.rows;
}

/** Validates residual data without requiring a partially seeded known catalog to be complete. */
async function assertHomologacaoData(client: Client, inventory: SchemaInventory): Promise<void> {
  const expected = expectedUsers();
  const users = await client.query<{ email: string; name: string }>(
    'SELECT email_normalized AS email, full_name AS name FROM public.users',
  );
  if (users.rows.some((user) => expected.get(user.email) !== user.name)) {
    throw dedicatedHomologacaoDatabaseError('found unexpected user identities or profile collisions');
  }

  await assertKnownCodes(client, 'roles', expectedRoles);
  await assertKnownCodes(client, 'permissions', expectedPermissions);
  await assertKnownCodes(client, 'event_categories', expectedCategories);
  const grants = await client.query<{ role_code: string; permission_code: string }>(
    `SELECT role.code AS role_code, permission.code AS permission_code
     FROM public.role_permissions rp
     JOIN public.roles role ON role.id = rp.role_id
     JOIN public.permissions permission ON permission.id = rp.permission_id`,
  );
  if (grants.rows.some((row) => !expectedRolePermissions.has(`${row.role_code}\n${row.permission_code}`))) {
    throw dedicatedHomologacaoDatabaseError('found unexpected role/permission grants');
  }

  const userRoles = await client.query<{
    email: string; role_code: string; organizer_id: string | null; revoked_at: Date | null;
  }>(
    `SELECT u.email_normalized AS email, role.code AS role_code,
            ur.organizer_id, ur.revoked_at
     FROM public.user_roles ur
     JOIN public.users u ON u.id = ur.user_id
     JOIN public.roles role ON role.id = ur.role_id`,
  );
  const masterEmail = homologacaoMasterEmail();
  const activeMasterGrants = userRoles.rows.filter((row) => !row.revoked_at && row.email === masterEmail);
  if (activeMasterGrants.length > 1 || activeMasterGrants.some((row) => (
    row.role_code !== 'master_global' || row.organizer_id !== null
  ))) {
    throw dedicatedHomologacaoDatabaseError('found unexpected active master role grants');
  }
  if (userRoles.rows.some((row) => !row.revoked_at && row.email !== masterEmail && row.organizer_id !== null)) {
    throw dedicatedHomologacaoDatabaseError('found unexpected active synthetic-user role grants');
  }

  const organizers = await client.query<{ id: string; name: string; fictitious: boolean }>(
    'SELECT id, legal_name AS name, is_fictitious AS fictitious FROM public.organizers',
  );
  if (organizers.rows.length > 1 || organizers.rows.some((row) => (
    row.name !== homologacaoOrganizerName || !row.fictitious
  ))) {
    throw dedicatedHomologacaoDatabaseError('found an organizer collision');
  }
  const organizerId = organizers.rows[0]?.id ?? null;

  const contracts = await client.query<{
    organizer_id: string; number: string; version: number; fictitious: boolean; synthetic: boolean;
  }>(
    `SELECT organizer_id, contract_number AS number, version, is_fictitious AS fictitious,
            terms_snapshot @> '{"synthetic":true}'::jsonb AS synthetic
     FROM public.organizer_contracts`,
  );
  if (contracts.rows.length > 1 || contracts.rows.some((row) => (
    row.organizer_id !== organizerId || row.number !== 'HOMOLOGACAO-JP2-001' || row.version !== 1
    || !row.fictitious || !row.synthetic
  ))) {
    throw dedicatedHomologacaoDatabaseError('found residual or conflicting organizer contracts');
  }

  const venues = await client.query<{ organizer_id: string; name: string; synthetic: boolean }>(
    `SELECT organizer_id, name, address_snapshot @> '{"synthetic":true}'::jsonb AS synthetic
     FROM public.venues`,
  );
  if (venues.rows.length > 1 || venues.rows.some((row) => (
    row.organizer_id !== organizerId || row.name !== 'Espaço da Homologação Masterplay' || !row.synthetic
  ))) {
    throw dedicatedHomologacaoDatabaseError('found residual or conflicting venues');
  }

  const events = await client.query<{
    id: string; organizer_id: string; slug: string; title: string; fictitious: boolean;
  }>(
    `SELECT id, organizer_id, slug, title, is_fictitious AS fictitious FROM public.events`,
  );
  if (events.rows.length > 1 || events.rows.some((row) => (
    row.organizer_id !== organizerId || row.slug !== homologacaoEventSlug
    || row.title !== homologacaoEventTitle || !row.fictitious
  ))) {
    throw dedicatedHomologacaoDatabaseError('found an event collision');
  }
  const eventId = events.rows[0]?.id ?? null;

  const revisions = await client.query<{
    event_id: string; organizer_id: string; revision: number; synthetic: boolean;
  }>(
    `SELECT event_id, organizer_id, revision,
            snapshot @> '{"synthetic":true}'::jsonb AS synthetic
     FROM public.event_revisions`,
  );
  if (revisions.rows.length > 1 || revisions.rows.some((row) => (
    row.event_id !== eventId || row.organizer_id !== organizerId || row.revision !== 1 || !row.synthetic
  ))) {
    throw dedicatedHomologacaoDatabaseError('found residual or conflicting event revisions');
  }

  await assertNoApplicationRows(client, businessTablesFor(inventory), 'found residual business/configuration data in');
  const audits = await client.query<{ action: string; organizer_id: string | null }>(
    'SELECT action, organizer_id FROM public.audit_logs',
  );
  if (audits.rows.some((row) => !row.action.startsWith('identity.') || row.organizer_id !== null)) {
    throw dedicatedHomologacaoDatabaseError('found residual non-identity audit entries');
  }
}

export type DedicatedHomologacaoState = 'empty' | 'ready' | 'adopt';

/**
 * Runs before migrations/seeds. The three outcomes:
 *  - 'empty': no application schema exists yet; migrations will create it.
 *  - 'ready': the complete schema, a valid migration history, the keyed marker
 *    and only homologação-residues — nothing to adopt.
 *  - 'adopt': the complete schema, a valid migration history and only
 *    homologação-residues with NO marker — the database is valid but its marker
 *    was never initialized, so adoption is permitted (and will happen, inside
 *    initializeHomologacaoDatabaseMarker, after the migration/seed flow).
 *
 * Anything else is a hard error: partial or unexpected schema, an invalid
 * migration history, a mismatched or duplicate marker, or any real tenant,
 * business or identity residue rejects the database outright.
 */
export async function assertDedicatedHomologacaoDatabase(
  adminConnectionString: string,
  runtimeConnectionString: string,
  encryptionKey: string,
): Promise<DedicatedHomologacaoState> {
  const fingerprint = homologacaoDatabaseFingerprint(encryptionKey);
  const inventory = await loadSchemaInventory();
  return withHomologacaoClients(adminConnectionString, runtimeConnectionString, async (admin, runtime) => {
    const objects = await readSchema(admin);
    if (objects.length === 0) return 'empty';
    assertCompleteSchema(objects, inventory);
    await assertMigrationHistory(admin, inventory, { requireAllApplied: true });
    await assertHomologacaoData(runtime, inventory);
    const marker = await readMarker(admin);
    if (marker.length === 0) return 'adopt';
    assertMarker(marker, fingerprint);
    return 'ready';
  });
}

/**
 * Runs after migrations and before the base seed. Returns true only when the
 * keyed marker was created in this call. When the database is already fully
 * migrated and valid but unmarked, this performs a controlled marker adoption:
 * complete schema, valid migration history, fully-validated homologação data,
 * then an atomic and idempotent marker insertion — never a DROP, TRUNCATE,
 * DELETE or other destructive operation.
 */
export async function initializeHomologacaoDatabaseMarker(
  adminConnectionString: string,
  runtimeConnectionString: string,
  encryptionKey: string,
): Promise<boolean> {
  const fingerprint = homologacaoDatabaseFingerprint(encryptionKey);
  const inventory = await loadSchemaInventory();
  return withHomologacaoClients(adminConnectionString, runtimeConnectionString, async (admin, runtime) => {
    const objects = await readSchema(admin);
    if (objects.length === 0) throw dedicatedHomologacaoDatabaseError('migrations did not create the application schema');
    assertCompleteSchema(objects, inventory);
    await assertMigrationHistory(admin, inventory, { requireAllApplied: true });
    const marker = await readMarker(admin);
    if (marker.length > 0) {
      assertMarker(marker, fingerprint);
      await assertHomologacaoData(runtime, inventory);
      return false;
    }
    // No marker yet: validate every residual homologação identity, tenant entry,
    // catalog line and migration before creating the marker.
    await assertHomologacaoData(runtime, inventory);
    try {
      await admin.query('BEGIN');
      await admin.query(
        'INSERT INTO public.homologacao_runtime_state (id, key_fingerprint) VALUES (1, $1) ON CONFLICT (id) DO NOTHING',
        [fingerprint],
      );
      const verified = await readMarker(admin);
      assertMarker(verified, fingerprint);
      await admin.query('COMMIT');
      return true;
    } catch (error) {
      await admin.query('ROLLBACK').catch(() => {});
      throw error instanceof Error ? error : new Error('homologação marker initialization failed');
    }
  });
}
