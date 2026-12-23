import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(value: Buffer): string {
  let bits = 0;
  let buffer = 0;
  let output = '';
  for (const byte of value) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += alphabet[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += alphabet[(buffer << (5 - bits)) & 31];
  return output;
}

export function base32Decode(value: string): Buffer {
  const normalized = value.replace(/=+$/u, '').toUpperCase();
  if (!normalized || !/^[A-Z2-7]+$/u.test(normalized)) throw new Error('Invalid base32 secret');
  let bits = 0;
  let buffer = 0;
  const output: number[] = [];
  for (const char of normalized) {
    buffer = (buffer << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      output.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpAtStep(secret: string, step: bigint, digits = 6): string {
  if (digits !== 6 && digits !== 8) throw new Error('Only 6 or 8 digits are supported');
  const key = base32Decode(secret);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(step);
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary = ((digest[offset]! & 0x7f) << 24) | (digest[offset + 1]! << 16)
    | (digest[offset + 2]! << 8) | digest[offset + 3]!;
  return String(binary % (10 ** digits)).padStart(digits, '0');
}

export function totp(secret: string, at = new Date(), digits = 6, periodSeconds = 30): string {
  return totpAtStep(secret, BigInt(Math.floor(at.getTime() / 1000 / periodSeconds)), digits);
}

/** Returns the matched time step so the caller can atomically prevent replay. */
export function matchTotp(secret: string, code: string, at = new Date(), periodSeconds = 30): bigint | null {
  if (!/^\d{6}$/u.test(code)) return null;
  const currentStep = BigInt(Math.floor(at.getTime() / 1000 / periodSeconds));
  for (const offset of [-1n, 0n, 1n]) {
    const step = currentStep + offset;
    if (step < 0n) continue;
    const expected = Buffer.from(totpAtStep(secret, step));
    const received = Buffer.from(code);
    if (expected.length === received.length && timingSafeEqual(expected, received)) return step;
  }
  return null;
}

export function provisioningUri(email: string, secret: string): string {
  const issuer = 'JP2 BUSINESS Holdings · PLATAFORMA MASTERPLAY';
  const label = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
