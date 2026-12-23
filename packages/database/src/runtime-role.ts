import { Client } from 'pg';
import { runtimeConnectionString, withDatabaseSsl } from './connection';

interface RoleAttributes {
  rolsuper: boolean;
  rolcreaterole: boolean;
  rolcreatedb: boolean;
  rolbypassrls: boolean;
  rolcanlogin: boolean;
  rolinherit: boolean;
}

const runtimeRole = 'jp2_runtime';
const commerceDefinerRole = 'jp2_commerce_definer';

async function attributes(client: Client, role: string): Promise<RoleAttributes | null> {
  const result = await client.query<RoleAttributes>(
    `SELECT rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolcanlogin, rolinherit
     FROM pg_roles WHERE rolname = $1`,
    [role],
  );
  return result.rows[0] ?? null;
}

function assertRuntimeAttributes(role: RoleAttributes | null): void {
  if (!role) {
    throw new Error(
      'Runtime role jp2_runtime is missing; create it with a PostgreSQL role administrator using RENDER_HOMOLOGACAO.md before deploying',
    );
  }
  if (role.rolsuper || role.rolcreaterole || role.rolcreatedb || role.rolbypassrls) {
    throw new Error('Runtime role jp2_runtime has forbidden administrative attributes');
  }
  if (!role.rolcanlogin || role.rolinherit) {
    throw new Error('Runtime role jp2_runtime must be LOGIN NOINHERIT');
  }
}

/**
 * The single authoritative, client-side TLS check for the runtime connection.
 * Neon's proxy terminates TLS for every connection, so pg_stat_ssl always
 * reports ssl=false and cannot confirm the handshake — only the client-side
 * stream state can. Never read pg_stat_ssl from here.
 */
export function isAuthorizedTlsStream(stream: unknown): boolean {
  if (!stream || typeof stream !== 'object') return false;
  const { authorized, authorizationError } = stream as {
    authorized?: unknown;
    authorizationError?: unknown;
  };
  return authorized === true && !authorizationError;
}

/**
 * Classifies a connect() failure as TLS-related (untrusted certificate,
 * hostname mismatch, handshake failure) or authentication failure. Anything
 * else keeps the historical auth-flavored rejection so unrelated controls
 * and messages are preserved.
 */
export function isTlsHandshakeFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /certificate|altnames|self.?signed|hostname.*match|unable to verify|TLS/i.test(message);
}

export async function assertRuntimeLogin(adminConnectionString: string, password: string): Promise<void> {
  const client = new Client({
    connectionString: withDatabaseSsl(runtimeConnectionString(adminConnectionString, password)),
  });
  try {
    await client.connect();
  } catch (error) {
    await client.end().catch(() => {});
    if (isTlsHandshakeFailure(error)) {
      throw new Error('Runtime PostgreSQL connection is not encrypted');
    }
    throw new Error(
      'jp2_runtime exists but RUNTIME_DATABASE_PASSWORD does not authenticate with the configured TLS mode; '
      + 'rotate the role password with a role administrator before deploying',
    );
  }
  try {
    if (!isAuthorizedTlsStream(client.connection?.stream)) {
      throw new Error('Runtime PostgreSQL connection is not encrypted');
    }
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Verifies the separately administered least-privilege login. Render's default
 * database owner is not assumed to have CREATEROLE, so bootstrap never creates
 * or alters this role. See RENDER_HOMOLOGACAO.md for the one-time administrative SQL.
 */
export async function ensureRuntimeRole(adminConnectionString: string, password: string): Promise<void> {
  if (password.length < 16 || password.length > 128) {
    throw new Error('RUNTIME_DATABASE_PASSWORD must contain between 16 and 128 characters');
  }
  const client = new Client({ connectionString: withDatabaseSsl(adminConnectionString) });
  await client.connect();
  try {
    const privileges = await client.query<{
      schema_create: boolean;
      database_create: boolean;
      database_connect: boolean;
    }>(
      `SELECT has_schema_privilege(current_user, 'public', 'CREATE') AS schema_create,
        has_database_privilege(current_user, current_database(), 'CREATE') AS database_create,
        has_database_privilege(current_user, current_database(), 'CONNECT') AS database_connect`,
    );
    const current = privileges.rows[0];
    if (!current?.schema_create || !current.database_create || !current.database_connect) {
      throw new Error(
        'Migration administrator lacks CREATE/CONNECT on the database or CREATE on schema public; '
        + 'run scripts/render/preflight.mjs',
      );
    }
    assertRuntimeAttributes(await attributes(client, runtimeRole));
    const definer = await attributes(client, commerceDefinerRole);
    if (!definer) {
      throw new Error('Definer role jp2_commerce_definer is missing; apply the one-time role SQL in RENDER_HOMOLOGACAO.md');
    }
    if (definer.rolsuper || definer.rolcreaterole || definer.rolcreatedb
      || definer.rolbypassrls || definer.rolcanlogin || !definer.rolinherit) {
      throw new Error('Definer role jp2_commerce_definer must be NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB INHERIT NOBYPASSRLS');
    }
    const memberships = await client.query<{ definer_inherits_runtime: boolean; admin_can_alter_definer: boolean; runtime_can_alter_definer: boolean }>(
      `SELECT pg_has_role('jp2_commerce_definer', 'jp2_runtime', 'MEMBER') AS definer_inherits_runtime,
        pg_has_role(current_user, 'jp2_commerce_definer', 'MEMBER') AS admin_can_alter_definer,
        pg_has_role('jp2_runtime', 'jp2_commerce_definer', 'MEMBER') AS runtime_can_alter_definer`,
    );
    const membership = memberships.rows[0];
    if (!membership?.definer_inherits_runtime || !membership.admin_can_alter_definer || membership.runtime_can_alter_definer) {
      throw new Error('Commerce definer memberships must be one-way: definer inherits runtime, admin inherits definer, runtime must not inherit definer');
    }
    await assertRuntimeLogin(adminConnectionString, password);
  } finally {
    await client.end();
  }
}
