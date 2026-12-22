import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assertRuntimeLogin, isAuthorizedTlsStream, isTlsHandshakeFailure } from './runtime-role';

const adminUrl = 'postgresql://neondb_owner:offline-admin-password-0000000@ep-rough-boat-bm7g7ydr.c-18.us-east-1.aws.neon.tech/neondb?sslmode=verify-full';
const runtimePassword = 'offline-fake-runtime-password-00000';

// The gate is client-side: pg is mocked so the scenarios are exercised without
// any network access. pg_stat_ssl is never read from assertRuntimeLogin — the
// structural harness (scripts/test-homologacao-render.mjs) asserts it too.
function makeClient() {
  return {
    connect: vi.fn(),
    end: vi.fn().mockResolvedValue(undefined),
    query: vi.fn(),
    connection: { stream: undefined as unknown },
  };
}
let client: ReturnType<typeof makeClient>;
vi.mock('pg', () => ({
  Client: vi.fn().mockImplementation(() => client),
}));

describe('runtime-role assertRuntimeLogin — client-side TLS gate', () => {
  beforeEach(() => {
    vi.stubEnv('DATABASE_SSL', 'verify-full');
    client = makeClient();
  });

  it('approves verify-full valid (pg_stat_ssl.ssl=false does not block)', async () => {
    client.connect.mockResolvedValue(undefined);
    client.connection.stream = { authorized: true, authorizationError: undefined };
    await expect(assertRuntimeLogin(adminUrl, runtimePassword)).resolves.toBeUndefined();
    // The client-side handshake is the only truth — pg_stat_ssl is never queried.
    expect(client.query).not.toHaveBeenCalled();
  });

  it('rejects an invalid certificate (unauthorized stream)', async () => {
    client.connect.mockResolvedValue(undefined);
    client.connection.stream = { authorized: false };
    await expect(assertRuntimeLogin(adminUrl, runtimePassword)).rejects.toThrow('Runtime PostgreSQL connection is not encrypted');
  });

  it('rejects an invalid certificate surfaced at connect time (tls classification)', async () => {
    client.connect.mockRejectedValue(Object.assign(new Error('unable to verify the first certificate'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }));
    await expect(assertRuntimeLogin(adminUrl, runtimePassword)).rejects.toThrow('Runtime PostgreSQL connection is not encrypted');
  });

  it('rejects an incompatible hostname at connect time (tls classification)', async () => {
    client.connect.mockRejectedValue(Object.assign(new Error("Hostname/IP does not match certificate's altnames: ['ep-other-host.example.com']"), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }));
    await expect(assertRuntimeLogin(adminUrl, runtimePassword)).rejects.toThrow('Runtime PostgreSQL connection is not encrypted');
  });

  it('rejects SSL disabled — plaintext connection is never authorized', async () => {
    client.connect.mockResolvedValue(undefined);
    client.connection.stream = {}; // net.Socket: no authorized property
    await expect(assertRuntimeLogin(adminUrl, runtimePassword)).rejects.toThrow('Runtime PostgreSQL connection is not encrypted');
  });

  it('rejects authorizationError even when authorized is true', async () => {
    client.connect.mockResolvedValue(undefined);
    client.connection.stream = { authorized: true, authorizationError: new Error('self-signed certificate') };
    await expect(assertRuntimeLogin(adminUrl, runtimePassword)).rejects.toThrow('Runtime PostgreSQL connection is not encrypted');
  });

  it('rejects password authentication failure with the preserved auth-flavored message', async () => {
    client.connect.mockRejectedValue(Object.assign(new Error('password authentication failed for user "jp2_runtime"'), { code: '28P01' }));
    await expect(assertRuntimeLogin(adminUrl, runtimePassword)).rejects.toThrow('does not authenticate with the configured TLS mode');
  });

  it('rejects unknown connect failures with the preserved auth-flavored message (no behavior change)', async () => {
    client.connect.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:5432'));
    await expect(assertRuntimeLogin(adminUrl, runtimePassword)).rejects.toThrow('does not authenticate with the configured TLS mode');
  });
});

describe('isAuthorizedTlsStream / isTlsHandshakeFailure — pure decisions', () => {
  it('approves only a stream that was authorized without an authorization error', () => {
    expect(isAuthorizedTlsStream({ authorized: true })).toBe(true);
    expect(isAuthorizedTlsStream({ authorized: false })).toBe(false);
    expect(isAuthorizedTlsStream({ authorized: true, authorizationError: new Error('x') })).toBe(false);
    expect(isAuthorizedTlsStream(undefined)).toBe(false);
    expect(isAuthorizedTlsStream(null)).toBe(false);
  });

  it('classifies handshake failures as TLS', () => {
    expect(isTlsHandshakeFailure(new Error('unable to verify the first certificate'))).toBe(true);
    expect(isTlsHandshakeFailure(new Error("Hostname/IP does not match certificate's altnames: ['x']"))).toBe(true);
    expect(isTlsHandshakeFailure(new Error('self-signed certificate'))).toBe(true);
  });

  it('does not classify auth or unrelated failures as TLS', () => {
    expect(isTlsHandshakeFailure(Object.assign(new Error('password authentication failed for user "jp2_runtime"'), { code: '28P01' }))).toBe(false);
    expect(isTlsHandshakeFailure(new Error('connect ECONNREFUSED 127.0.0.1:5432'))).toBe(false);
  });
});
