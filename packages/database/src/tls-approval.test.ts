import { describe, expect, it } from 'vitest';
import { evaluateHomologacaoApproval, type ClientSideTlsApprovalInput } from './tls-approval';

// Happy path: every mandatory control approved (admin + runtime, verify-full).
const base: ClientSideTlsApprovalInput = {
  schemaCreate: true,
  databaseConnect: true,
  databaseCreate: true,
  runtimeSafe: true,
  runtimeDatabaseConnect: true,
  definerSafe: true,
  runtimeAuthentication: true,
  sslMode: 'verify-full',
  administratorCertificateAuthorized: true,
  runtimeCertificateAuthorized: true,
};

describe('evaluateHomologacaoApproval — client-side TLS approval', () => {
  it('approves admin and runtime with valid verify-full', () => {
    const approval = evaluateHomologacaoApproval(base);
    expect(approval.tlsReady).toBe(true);
    expect(approval.runtimeTlsReady).toBe(true);
    expect(approval.certificateVerified).toBe(true);
    expect(approval.ready).toBe(true);
  });

  it('rejects an invalid certificate (admin certificate not authorized)', () => {
    const approval = evaluateHomologacaoApproval({ ...base, administratorCertificateAuthorized: false });
    expect(approval.tlsReady).toBe(false);
    expect(approval.certificateVerified).toBe(false);
    expect(approval.ready).toBe(false);
  });

  it('rejects an invalid certificate (runtime certificate not authorized)', () => {
    const approval = evaluateHomologacaoApproval({ ...base, runtimeCertificateAuthorized: false });
    expect(approval.tlsReady).toBe(false);
    expect(approval.runtimeTlsReady).toBe(false);
    expect(approval.certificateVerified).toBe(false);
    expect(approval.ready).toBe(false);
  });

  it('rejects an incompatible hostname (verification failure for both roles)', () => {
    // A hostname mismatch or CA failure aborts the verify-full handshake:
    // certificateAuthorized is false for both roles.
    const approval = evaluateHomologacaoApproval({
      ...base,
      administratorCertificateAuthorized: false,
      runtimeCertificateAuthorized: false,
    });
    expect(approval.tlsReady).toBe(false);
    expect(approval.runtimeTlsReady).toBe(false);
    expect(approval.certificateVerified).toBe(false);
    expect(approval.ready).toBe(false);
  });

  it('rejects SSL disabled — verify-full is the only acceptable TLS mode', () => {
    const approval = evaluateHomologacaoApproval({ ...base, sslMode: 'disable' });
    expect(approval.tlsReady).toBe(false);
    expect(approval.runtimeTlsReady).toBe(false);
    expect(approval.ready).toBe(false);
  });

  it('rejects require/no-verify/prefer — no fallback modes may be approved', () => {
    for (const mode of ['require', 'no-verify', 'prefer']) {
      const approval = evaluateHomologacaoApproval({ ...base, sslMode: mode });
      expect(approval.tlsReady).toBe(false);
      expect(approval.certificateVerified).toBe(false);
      expect(approval.ready).toBe(false);
    }
  });

  it('rejects authentication failure', () => {
    const approval = evaluateHomologacaoApproval({ ...base, runtimeAuthentication: false });
    expect(approval.certificateVerified).toBe(true); // client-side TLS is separate
    expect(approval.ready).toBe(false);
  });

  it('rejects missing CONNECT (administrator)', () => {
    const approval = evaluateHomologacaoApproval({ ...base, databaseConnect: false });
    expect(approval.ready).toBe(false);
  });

  it('rejects missing CONNECT (runtime)', () => {
    const approval = evaluateHomologacaoApproval({ ...base, runtimeDatabaseConnect: false });
    expect(approval.ready).toBe(false);
  });

  it('rejects integrity failure (definer not safe)', () => {
    const approval = evaluateHomologacaoApproval({ ...base, definerSafe: false });
    expect(approval.ready).toBe(false);
  });

  it('rejects runtime role not safe', () => {
    const approval = evaluateHomologacaoApproval({ ...base, runtimeSafe: false });
    expect(approval.ready).toBe(false);
  });

  it('pg_stat_ssl.ssl=false with both certificates authorized does NOT block approval', () => {
    // Neon's proxy terminates TLS, so server-side pg_stat_ssl always reports
    // ssl=false on this topology. The approval function intentionally takes no
    // server-side ssl input; an accidental server-side field must be ignored.
    const approval = evaluateHomologacaoApproval({
      ...base,
      tlsActive: false,
      runtimeTlsActive: false,
      tlsVersion: null,
      runtimeTlsVersion: null,
    } as ClientSideTlsApprovalInput & Record<string, unknown>);
    expect(approval.tlsReady).toBe(true);
    expect(approval.runtimeTlsReady).toBe(true);
    expect(approval.certificateVerified).toBe(true);
    expect(approval.ready).toBe(true);
  });
});
