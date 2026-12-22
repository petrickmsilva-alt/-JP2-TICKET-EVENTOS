export const databaseSslModes = ['disable', 'require', 'no-verify', 'verify-full'] as const;
export type DatabaseSslMode = (typeof databaseSslModes)[number];

/**
 * Applies the explicit TLS policy used by both Prisma and direct pg clients.
 * `require` and the legacy `no-verify` alias encrypt without validating the
 * certificate; they exist for Render's self-signed internal Postgres endpoint
 * and are not production certificate-verification strategies. `disable` is
 * accepted only for local tests and is rejected by the Render start wrapper.
 */
export function withDatabaseSsl(
  connectionString: string,
  mode: string | undefined = process.env.DATABASE_SSL,
): string {
  if (!mode) return connectionString;
  if (!(databaseSslModes as readonly string[]).includes(mode)) {
    throw new Error(`DATABASE_SSL must be one of: ${databaseSslModes.join(', ')}`);
  }
  const url = new URL(connectionString);
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw new Error('DATABASE_URL must use postgresql:// or postgres://');
  }
  url.searchParams.delete('ssl');
  url.searchParams.delete('uselibpqcompat');
  url.searchParams.set('sslmode', mode);
  // pg-connection-string otherwise treats require like verify-full. Libpq
  // compatibility is what makes require mean encryption without CA/hostname
  // verification. no-verify is pg's explicit legacy alias and must not use it.
  if (mode === 'require') url.searchParams.set('uselibpqcompat', 'true');
  return url.toString();
}

/** Derives the least-privilege runtime URL without exposing it in logs. */
export function runtimeConnectionString(adminConnectionString: string, password: string): string {
  if (password.length < 16 || password.length > 128) {
    throw new Error('RUNTIME_DATABASE_PASSWORD must contain between 16 and 128 characters');
  }
  const url = new URL(adminConnectionString);
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw new Error('DATABASE_URL must use postgresql:// or postgres://');
  }
  if (!url.hostname) throw new Error('DATABASE_URL must include a database host');
  url.username = 'jp2_runtime';
  // Encode the raw password explicitly: the WHATWG URL password setter does not
  // percent-encode `%`, which corrupts the round-trip through pg-connection-string
  // for any password containing characters the setter leaves unencoded.
  url.password = encodeURIComponent(password);
  return url.toString();
}
