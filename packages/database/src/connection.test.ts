import { describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { runtimeConnectionString, withDatabaseSsl } from './connection';

function sslOf(client: Client): unknown {
  return (client as unknown as { connectionParameters: { ssl: unknown } }).connectionParameters.ssl;
}

describe('database connection deployment settings', () => {
  it('preserves the connection string when no explicit TLS mode is set', () => {
    const previous = process.env.DATABASE_SSL;
    delete process.env.DATABASE_SSL;
    try {
      const url = 'postgresql://user:pass@127.0.0.1:5432/jp2?schema=public';
      expect(withDatabaseSsl(url, undefined)).toBe(url);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_SSL;
      else process.env.DATABASE_SSL = previous;
    }
  });

  it('uses libpq require semantics to encrypt without certificate validation', () => {
    const url = withDatabaseSsl(
      'postgresql://user:pass@db.internal:5432/jp2?ssl=true&uselibpqcompat=false',
      'require',
    );
    expect(new URL(url).searchParams.get('uselibpqcompat')).toBe('true');
    expect(new URL(url).searchParams.get('ssl')).toBeNull();
    const client = new Client({ connectionString: url });
    expect(sslOf(client)).toEqual({ rejectUnauthorized: false });
  });

  it('supports the explicit legacy no-verify alias without libpq compatibility', () => {
    const url = withDatabaseSsl('postgresql://user:pass@db.internal:5432/jp2?ssl=true', 'no-verify');
    expect(new URL(url).searchParams.has('uselibpqcompat')).toBe(false);
    const client = new Client({ connectionString: url });
    expect(sslOf(client)).toEqual({ rejectUnauthorized: false });
  });

  it('disables TLS only when explicitly requested for a local test', () => {
    const url = withDatabaseSsl('postgresql://user:pass@127.0.0.1:5432/jp2?ssl=true', 'disable');
    const client = new Client({ connectionString: url });
    expect(sslOf(client)).toBe(false);
  });

  it('supports certificate and hostname verification', () => {
    const url = withDatabaseSsl('postgresql://user:pass@db.example.com:5432/jp2', 'verify-full');
    const client = new Client({ connectionString: url });
    expect(sslOf(client)).toEqual({});
  });

  it('rejects unknown TLS modes', () => {
    expect(() => withDatabaseSsl('postgresql://u:p@localhost/db', 'prefer')).toThrow(/DATABASE_SSL/);
  });

  it('derives a runtime URL with encoded credentials and without logging secrets', () => {
    const url = new URL(runtimeConnectionString(
      'postgresql://admin:admin-secret@db.internal:5432/jp2?schema=public',
      'runtime p@ss/word:2026',
    ));
    expect(url.username).toBe('jp2_runtime');
    expect(decodeURIComponent(url.password)).toBe('runtime p@ss/word:2026');
    expect(url.hostname).toBe('db.internal');
    expect(url.searchParams.get('schema')).toBe('public');
    expect(() => runtimeConnectionString('postgresql://u:p@localhost/db', 'short')).toThrow(/16 and 128/);
  });
});
