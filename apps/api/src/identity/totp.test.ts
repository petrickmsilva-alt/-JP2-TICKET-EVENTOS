import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, matchTotp, totp, totpAtStep } from './totp';

const rfcSecret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));

describe('TOTP RFC 6238', () => {
  it.each([
    [59, '94287082'], [1_111_111_109, '07081804'], [1_111_111_111, '14050471'],
    [1_234_567_890, '89005924'], [2_000_000_000, '69279037'], [20_000_000_000, '65353130'],
  ])('matches the SHA-1 vector at %i', (seconds, expected) => {
    const step = BigInt(Math.floor(seconds / 30));
    expect(totpAtStep(rfcSecret, step, 8)).toBe(expected);
  });

  it('round-trips base32 and verifies only the configured window', () => {
    const secret = base32Encode(Buffer.from('another test secret'));
    expect(base32Decode(secret).toString()).toBe('another test secret');
    const at = new Date('2026-12-18T12:00:00Z');
    const code = totp(secret, at);
    expect(matchTotp(secret, code, at)).toBe(BigInt(Math.floor(at.getTime() / 30_000)));
    expect(matchTotp(secret, code, new Date(at.getTime() + 90_000))).toBeNull();
    expect(matchTotp(secret, '000000', at)).toBeNull();
  });
});
