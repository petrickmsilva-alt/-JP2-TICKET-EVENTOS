// Client-side TLS approval for the Neon homologação.
//
// Neon's proxy terminates TLS for every connection, direct and pooled
// (https://neon.com/docs/connect/connect-securely): the client validates the
// certificate and hostname during the TLS handshake (sslmode=verify-full),
// while server-side pg_stat_ssl always reports ssl=false. The server-side view
// is kept in the preflight report as a diagnostic only and is NEVER used to
// block approval here.
export interface ClientSideTlsApprovalInput {
  schemaCreate: boolean;
  databaseConnect: boolean;
  databaseCreate: boolean;
  runtimeSafe: boolean;
  runtimeDatabaseConnect: boolean;
  definerSafe: boolean;
  runtimeAuthentication: boolean;
  sslMode: string;
  administratorCertificateAuthorized: boolean;
  runtimeCertificateAuthorized: boolean;
}

export interface ClientSideTlsApproval {
  ready: boolean;
  tlsReady: boolean;
  runtimeTlsReady: boolean;
  certificateVerified: boolean;
}

/**
 * Evaluates the Neon homologação approval from client-side truth only.
 *
 * Rules locked by the Diretor:
 * - ready is true only when every mandatory control (identity, auth,
 *   permissions, integrity, client-side TLS) is approved;
 * - tlsReady represents client-side TLS validation of both roles;
 * - runtimeTlsReady represents client-side TLS validation of the runtime;
 * - certificateVerified represents validation of both roles' certificates;
 * - sslmode=verify-full only — never require/prefer/disable.
 */
export function evaluateHomologacaoApproval(input: ClientSideTlsApprovalInput): ClientSideTlsApproval {
  const tlsReady = input.sslMode === 'verify-full'
    && input.administratorCertificateAuthorized
    && input.runtimeCertificateAuthorized;
  const runtimeTlsReady = input.sslMode === 'verify-full'
    && input.runtimeCertificateAuthorized;
  const certificateVerified = input.sslMode === 'verify-full'
    && input.administratorCertificateAuthorized
    && input.runtimeCertificateAuthorized;
  const ready = Boolean(input.schemaCreate && input.databaseConnect && input.databaseCreate
    && input.runtimeSafe && input.runtimeDatabaseConnect
    && input.definerSafe && input.runtimeAuthentication
    && tlsReady && runtimeTlsReady);
  return { ready, tlsReady, runtimeTlsReady, certificateVerified };
}
