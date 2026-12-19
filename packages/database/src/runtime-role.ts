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
      'Runtime role jp2_runtime is missing; create it with a PostgreSQL role administrator using RENDER_DEMO.md before deploying',
    );
  }
  if (role.rolsuper || role.rolcreaterole || role.rolcreatedb || role.rolbypassrls) {
    throw new Error('Runtime role jp2_runtime has forbidden administrative attributes');
  }
  if (!role.rolcanlogin || role.rolinherit) {
    throw new Error('Runtime role jp2_runtime must be LOGIN NOINHERIT');
  }
}

async function assertRuntimeLogin(adminConnectionString: string, password: string): Promise<void> {
  const client = new Client({
    connectionString: withDatabaseSsl(runtimeConnectionString(adminConnectionString, password)),
  });
  try {
    await client.connect();
  } catch {
    await client.end().catch(() => {});
    throw new Error(
      'jp2_runtime exists but RUNTIME_DATABASE_PASSWORD does not authenticate with the configured TLS mode; '
      + 'rotate the role password with a role administrator before deploying',
    );
  }
  try {
    const result = await client.query<{ ssl: boolean }>(
      'SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()',
    );
    if (process.env.DATABASE_SSL && process.env.DATABASE_SSL !== 'disable' && result.rows[0]?.ssl !== true) {
      throw new Error('Runtime PostgreSQL connection is not encrypted');
    }
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Verifies the separately administered least-privilege login. Render's default
 * database owner is not assumed to have CREATEROLE, so bootstrap never creates
 * or alters this role. See RENDER_DEMO.md for the one-time administrative SQL.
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
    await assertRuntimeLogin(adminConnectionString, password);
  } finally {
    await client.end();
  }
}
