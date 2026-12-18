import { describe, expect, it } from 'vitest';
import { requestHash } from './idempotency.service';

describe('requestHash', () => {
  it('is stable across object key order and distinguishes payload changes', () => {
    expect(requestHash({ b: 2, a: { d: 4, c: 3 } })).toBe(requestHash({ a: { c: 3, d: 4 }, b: 2 }));
    expect(requestHash({ a: 1 })).not.toBe(requestHash({ a: 2 }));
  });
});
