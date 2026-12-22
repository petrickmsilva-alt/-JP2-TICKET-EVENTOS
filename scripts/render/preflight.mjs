import {
  databaseModule, databaseRequire, redact, requiredEnv, runtimeConnectionString, withDatabaseSsl,
} from './shared.mjs';

function certificateAuthorized(client) {
  const stream = client.connection?.stream;
  return stream?.authorized === true && !stream.authorizationError;
}

// Capture a runtime failure with its stage and SQLSTATE without ever leaking
// credentials into stderr or the report. Never throw from this helper.
function describeRuntimeError(error, stage) {
  const raw = error instanceof Error ? error.message : String(error);
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : null;
  return { stage, code, message: redact(raw) };
}

async function preflight() {
  const connectionString = requiredEnv('DATABASE_URL');
  const sslMode = requiredEnv('DATABASE_SSL');
  const runtimePassword = requiredEnv('RUNTIME_DATABASE_PASSWORD');
  if (!['disable', 'require', 'no-verify', 'verify-full'].includes(sslMode)) {
    throw new Error('DATABASE_SSL must be disable, require, no-verify or verify-full');
  }
  const production = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';
  if (production && sslMode !== 'verify-full') {
    throw new Error('Production preflight requires DATABASE_SSL=verify-full for the Neon-backed homologação');
  }

  // Fail fast on topology/identity problems BEFORE opening any connection or
  // advisory path: the approved Neon topology must match the blueprint, not
  // merely connect. This is the same offline validator the bootstrap runs.
  const { assertNeonTargetUrlIdentity } = databaseModule('homologacao-preflight');
  const { evaluateHomologacaoApproval } = databaseModule('tls-approval');
  const runtimeUrl = runtimeConnectionString(connectionString, runtimePassword);
  assertNeonTargetUrlIdentity(connectionString, runtimeUrl);
  console.log('Neon homologação target verified: direct .neon.tech host, neondb/neondb_owner/jp2_runtime, verify-full.');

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
        has_database_privilege('jp2_runtime', current_database(), 'CREATE') AS database_create,
        has_database_privilege('jp2_runtime', current_database(), 'CONNECT') AS database_connect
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
    let runtimeTlsVersion = null;
    let runtimeError = null;
    if (runtimeRole) {
      runtimeClient = new Client({
        connectionString: withDatabaseSsl(runtimeUrl, sslMode),
      });
      let runtimeConnected = false;
      try {
        await runtimeClient.connect();
        runtimeConnected = true;
        // The TLS handshake + certificate verification are truthful once connect
        // returns; later query failures must not erase this state.
        runtimeCertificateAuthorized = certificateAuthorized(runtimeClient);
      } catch (error) {
        runtimeError = describeRuntimeError(error, 'connect');
      }
      if (runtimeConnected) {
        try {
          await runtimeClient.query('SELECT 1');
          runtimeAuthentication = true;
        } catch (error) {
          runtimeAuthentication = false;
          if (!runtimeError) runtimeError = describeRuntimeError(error, 'query');
        }
        try {
          const runtimeTls = await runtimeClient.query(
            'SELECT ssl, version, cipher FROM pg_stat_ssl WHERE pid = pg_backend_pid()',
          );
          runtimeTlsActive = runtimeTls.rows[0]?.ssl === true;
          runtimeTlsVersion = runtimeTls.rows[0]?.version ?? null;
        } catch (error) {
          runtimeTlsActive = false;
          if (!runtimeError) runtimeError = describeRuntimeError(error, 'tls');
        }
      }
    }

    // Client-side TLS approval: Neon's proxy terminates TLS, so pg_stat_ssl
    // always reports ssl=false on this topology and must never block readiness.
    // The client-side handshake (sslmode=verify-full) is the documented truth;
    // administratorCertificateAuthorized/runtimeCertificateAuthorized carry it.
    const approval = evaluateHomologacaoApproval({
      schemaCreate: Boolean(current?.schema_create),
      databaseConnect: Boolean(current?.database_connect),
      databaseCreate: Boolean(current?.database_create),
      runtimeSafe,
      runtimeDatabaseConnect: Boolean(runtimeRole?.database_connect),
      definerSafe,
      runtimeAuthentication,
      sslMode,
      administratorCertificateAuthorized,
      runtimeCertificateAuthorized,
    });
    const report = {
      ready: approval.ready,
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
        runtimeDatabaseConnect: Boolean(runtimeRole?.database_connect),
        runtimeAuthentication,
        administratorCertificateAuthorized,
        runtimeCertificateAuthorized,
        runtimeError,
        certificateVerified: approval.certificateVerified,
        tlsReady: approval.tlsReady,
        runtimeTlsReady: approval.runtimeTlsReady,
        // Diagnostic only: server-side pg_stat_ssl view, NOT client-side TLS validation.
        tlsActive,
        runtimeTlsActive,
        tlsVersion: tls.rows[0]?.version ?? null,
        runtimeTlsVersion,
        tlsDiagnostics: {
          source: 'pg_stat_ssl',
          scope: 'server-side diagnostic only; does not represent client-side TLS validation',
          note: 'Neon terminates TLS at its proxy and reports the connection as unencrypted server-side; sslmode=verify-full handshake success is reported by administratorCertificateAuthorized and runtimeCertificateAuthorized.',
        },
      },
    };
    console.log(JSON.stringify(report, null, 2));
    if (sslMode === 'require' || sslMode === 'no-verify') {
      console.warn('WARNING: TLS encrypts without authenticating the Postgres certificate; the Neon-backed homologação requires verify-full.');
    }
    if (runtimeError) {
      console.error(`Runtime connection failed at ${runtimeError.stage}: ${runtimeError.message}`);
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
