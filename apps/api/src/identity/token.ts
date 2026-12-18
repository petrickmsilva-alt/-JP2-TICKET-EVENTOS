import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function hashToken(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('base64url');
}

export function safeEqual(left: string, right: string): boolean {
  const leftDigest = createHash('sha256').update(left, 'utf8').digest();
  const rightDigest = createHash('sha256').update(right, 'utf8').digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

export function createOpaqueToken(id: string): { token: string; hash: string } {
  const secret = randomBytes(32).toString('base64url');
  const token = `${id}.${secret}`;
  return { token, hash: hashToken(secret) };
}

export function parseOpaqueToken(token: string): { id: string; secret: string } | null {
  const separator = token.indexOf('.');
  if (separator <= 0) return null;
  const id = token.slice(0, separator);
  const secret = token.slice(separator + 1);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuid.test(id) || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return null;
  return { id, secret };
}

export function createCsrfToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}
