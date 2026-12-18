import { describe, expect, it } from 'vitest';
import { createCsrfToken, createOpaqueToken, hashToken, parseOpaqueToken, safeEqual } from './token';

describe('opaque session tokens', () => {
  it('stores only a hash and parses the random credential', () => {
    const created = createOpaqueToken('123e4567-e89b-42d3-a456-426614174000');
    const parsed = parseOpaqueToken(created.token);
    expect(parsed).not.toBeNull();
    expect(created.hash).toBe(hashToken(parsed!.secret));
    expect(created.token).not.toContain(created.hash);
    expect(safeEqual(created.hash, hashToken(parsed!.secret))).toBe(true);
    expect(parseOpaqueToken('not-a-token')).toBeNull();
  });

  it('creates independent CSRF credentials', () => {
    const first = createCsrfToken();
    const second = createCsrfToken();
    expect(first.token).not.toBe(second.token);
    expect(first.hash).toBe(hashToken(first.token));
  });
});
