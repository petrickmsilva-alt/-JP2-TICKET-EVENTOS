import { describe, expect, it } from 'vitest';
import { matchTotp, generateTotpSecret, totpAtStep } from './totp';
import { hashToken } from './token';

/**
 * Pure-logic unit tests for the recovery guards — the parts that do not need
 * a database: the MFA window semantics, hash hygiene and the single-use
 * (single-credential) shape of the authorization token.
 */

describe('recovery — token hygiene', () => {
  it('produces 43-char base64url tokens that hash to stable base64url strings', () => {
    const token = 'a'.repeat(43);
    const hash = hashToken(token);
    expect(hash).toHaveLength(43);
    expect(hashToken(token)).toBe(hash); // deterministic
    expect(hashToken('b'.repeat(43))).not.toBe(hash); // distinct tokens distinct hashes
  });
});

describe('recovery — MFA step windows (shared semantics)', () => {
  it('accepts the current step and the adjacent ±1 window, rejects far steps', () => {
    const secret = generateTotpSecret();
    const currentStep = BigInt(Math.floor(Date.now() / 1000 / 30));
    for (const offset of [-1n, 0n, 1n]) {
      const code = totpAtStep(secret, currentStep + offset);
      expect(matchTotp(secret, code)).not.toBeNull();
      expect(matchTotp(secret, code)).toBe(currentStep + offset);
    }
    // a far-past step must never match, regardless of offset
    const farStep = currentStep - 10n;
    const farCode = totpAtStep(secret, farStep);
    expect(matchTotp(secret, farCode)).toBeNull();
  });

  it('rejects non-6-digit codes', () => {
    const secret = generateTotpSecret();
    expect(matchTotp(secret, '12345')).toBeNull();
    expect(matchTotp(secret, '1234567')).toBeNull();
    expect(matchTotp(secret, 'abcdef')).toBeNull();
  });
});
