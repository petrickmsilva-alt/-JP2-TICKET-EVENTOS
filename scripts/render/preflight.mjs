import {
  databaseRequire, redact, requiredEnv, runtimeConnectionString, withDatabaseSsl,
} from './shared.mjs';

function certificateAuthorized(client) {
  const stream = client.connection?.stream;
  return stream?.authorized === true && !stream.authorizationError;
}

async function preflight() {
  const connectionString = requiredEnv('DATABASE_URL');
  const sslMode = requiredEnv('DATABASE_SSL');
  requiredEnv('RUNTIME_DATABASE_PASSWORD');
  if (!['disable', 'require', 'no-verify', 'verify-full'].includes(sslMode)) {
    throw new Error('DATABASE_SSL must be disable, require, no-verify or verify-full');
  }
  const production = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';
  if (production && sslMode === 'disable') throw new Error('Production preflight forbids plaintext PostgreSQL');

  const { Client } = databaseRequire('pg');
  const client = new Client({ connectionString: withDatabaseSsl(connectionString, sslMode) });
  await client.connect();
  const administratorCertificateAuthorized = certificateAuthorized(client);
  let runtimeClient;
  let runtimeCertificateAuthorized = false;
  try {
    const admin = await client.query(
      `SELECT rolname AS name, rolsuper, rolcreaterole,
        has_schema_privilege(current_user, 'public', 'CREATE') AS schema_create,
        has_database_privilege(current_user, current_database(), 'CONNECT') AS database_connect,
        has_database_privilege(current_user, current_database(), 'CREATE') AS database_create
       FROM pg_roles WHERE rolname = current_user`,
    );
    const runtime = await client.query(
      `SELECT rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolcanlogin, rolinherit,
        has_schema_privilege('jp2_runtime', 'public', 'CREATE') AS schema_create,
        has_database_privilege('jp2_runtime', current_database(), 'CREATE') AS database_create
       FROM pg_roles WHERE rolname = 'jp2_runtime'`,
    );
    const tls = await client.query('SELECT ssl, version, cipher FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
    const current = admin.rows[0];
    const runtimeRole = runtime.rows[0] ?? null;
    const tlsActive = tls.rows[0]?.ssl === true;
    const runtimeSafe = Boolean(runtimeRole && !runtimeRole.rolsuper && !runtimeRole.rolcreaterole
      && !runtimeRole.rolcreatedb && !runtimeRole.rolbypassrls && runtimeRole.rolcanlogin
      && !runtimeRole.rolinherit && !runtimeRole.schema_create && !runtimeRole.database_create);
    const definerResult = await client.query(
      `SELECT rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolcanlogin, rolinherit,
        pg_has_role('jp2_commerce_definer', 'jp2_runtime', 'MEMBER') AS inherits_runtime,
        pg_has_role(current_user, 'jp2_commerce_definer', 'MEMBER') AS admin_can_alter,
        pg_has_role('jp2_runtime', 'jp2_commerce_definer', 'MEMBER') AS runtime_can_alter
       FROM pg_roles WHERE rolname = 'jp2_commerce_definer'`,
    );
    const definer = definerResult.rows[0] ?? null;
    const definerSafe = Boolean(definer && !definer.rolsuper && !definer.rolcreaterole
      && !definer.rolcreatedb && !definer.rolbypassrls && !definer.rolcanlogin && definer.rolinherit
      && definer.inherits_runtime && definer.admin_can_alter && !definer.runtime_can_alter);

    let runtimeAuthentication = false;
    let runtimeTlsActive = false;
    if (runtimeRole) {
      runtimeClient = new Client({
        connectionString: withDatabaseSsl(
          runtimeConnectionString(connectionString, process.env.RUNTIME_DATABASE_PASSWORD),
          sslMode,
        ),
      });
      try {
        await runtimeClient.connect();
        runtimeCertificateAuthorized = certificateAuthorized(runtimeClient);
        await runtimeClient.query('SELECT 1');
        runtimeAuthentication = true;
        const runtimeTls = await runtimeClient.query(
          'SELECT ssl, version, cipher FROM pg_stat_ssl WHERE pid = pg_backend_pid()',
        );
        runtimeTlsActive = runtimeTls.rows[0]?.ssl === true;
      } catch {
        runtimeAuthentication = false;
        runtimeTlsActive = false;
        runtimeCertificateAuthorized = false;
      }
    }

    const tlsReady = sslMode === 'disable' ? !production : tlsActive
      && (sslMode !== 'verify-full' || administratorCertificateAuthorized);
    const runtimeTlsReady = sslMode === 'disable' ? !production : runtimeTlsActive
      && (sslMode !== 'verify-full' || runtimeCertificateAuthorized);
    const report = {
      ready: Boolean(current?.schema_create && current?.database_connect && current?.database_create
        && runtimeSafe && definerSafe && runtimeAuthentication && tlsReady && runtimeTlsReady),
      administrator: current?.name,
      database: await client.query('SELECT current_database() AS name').then((result) => result.rows[0]?.name),
      checks: {
        schemaCreate: Boolean(current?.schema_create),
        databaseConnect: Boolean(current?.database_connect),
        databaseCreate: Boolean(current?.database_create),
        administratorCanCreateRoles: Boolean(current?.rolsuper || current?.rolcreaterole),
        runtimeRoleExists: Boolean(runtimeRole),
        runtimeRoleSafe: runtimeSafe,
        commerceDefinerExists: Boolean(definer),
        commerceDefinerSafe: definerSafe,
        runtimeAuthentication,
        tlsActive,
        runtimeTlsActive,
        tlsVersion: tls.rows[0]?.version ?? null,
        runtimeTlsVersion: null,
        administratorCertificateAuthorized,
        runtimeCertificateAuthorized,
        certificateVerified: sslMode === 'verify-full' && administratorCertificateAuthorized
          && runtimeCertificateAuthorized && tlsActive && runtimeTlsActive,
      },
    };
    if (runtimeClient && runtimeAuthentication) {
      const runtimeTls = await runtimeClient.query(
        'SELECT version FROM pg_stat_ssl WHERE pid = pg_backend_pid()',
      );
      report.checks.runtimeTlsVersion = runtimeTls.rows[0]?.version ?? null;
    }
    console.log(JSON.stringify(report, null, 2));
    if (sslMode === 'require' || sslMode === 'no-verify') {
      console.warn('WARNING: TLS encrypts without authenticating the Postgres certificate; use only for the documented Render internal endpoint.');
    }
    if (!runtimeRole) {
      console.error('Create jp2_runtime first with a PostgreSQL role administrator; see RENDER_HOMOLOGACAO.md.');
    }
    if (!report.ready) process.exitCode = 1;
  } finally {
    if (runtimeClient) await runtimeClient.end().catch(() => {});
    await client.end();
  }
}

preflight().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : 'Preflight failed'));
  process.exitCode = 1;
});
