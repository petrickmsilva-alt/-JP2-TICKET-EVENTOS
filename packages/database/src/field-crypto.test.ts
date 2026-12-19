import { describe, expect, it } from 'vitest';
import { FieldCrypto } from './field-crypto';

const key = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';

describe('FieldCrypto', () => {
  it('encrypts with a random IV and decrypts round-trip', () => {
    const crypto = new FieldCrypto(key);
    const first = crypto.encrypt('fictitious-tax-id');
    const second = crypto.encrypt('fictitious-tax-id');
    expect(first).not.toBe(second);
    expect(first).not.toContain('fictitious-tax-id');
    expect(crypto.decrypt(first)).toBe('fictitious-tax-id');
    expect(crypto.hash('value')).toBe(crypto.hash('value'));
  });

  it('rejects tampering and invalid keys', () => {
    const crypto = new FieldCrypto(key);
    const payload = crypto.encrypt('secret');
    const parts = payload.split('.');
    parts[2] = `${parts[2]!.startsWith('A') ? 'B' : 'A'}${parts[2]!.slice(1)}`;
    expect(() => crypto.decrypt(parts.join('.'))).toThrow();
    expect(() => new FieldCrypto('Y2hvcnQ=')).toThrow('32 bytes');
  });
});
