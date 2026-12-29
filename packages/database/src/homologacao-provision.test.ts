import { describe, expect, it } from 'vitest';
import {
  assertMasterName,
  assertMasterPassword,
  validateMasterEmail,
} from './homologacao-provision';

describe('mission 3 — MASTER_ADMIN identity validation (login contract)', () => {
  describe('validateMasterEmail (same contract as login)', () => {
    // Every address in this list must be accepted by the exact zod contract
    // the login flow applies.
    it.each([
      'a@b.co',
      'director@mission3.test',
      'first.last.dots@example.com',
      'a_b@c.com',
      'user+tag@other.com',
      'a@another.domain.test',
    ])('accepts valid address: %s', (email) => {
      expect(validateMasterEmail(email)).toBe(email.toLowerCase());
    });

    it('accepts and lowercases an uppercased address', () => {
      expect(validateMasterEmail('ALL_CAPS@EXAMPLE.COM')).toBe('all_caps@example.com');
    });

    // Addresses the login flow rejects must never be provisionable as the
    // director. Double dots and leading/trailing dots in the local part are
    // included explicitly — the director must not be able to sign in with one
    // either.
    it.each([
      'a..b@x.com',
      '.leading@x.com',
      'trailing.@x.com',
      'a b@x.com',
      '@x.com',
      'a@',
      'x@y',
      'a@b..c',
      'director@mission3.test.',
      'a@b.c',
      'a@b.c.d',
      'a@[x.com]',
      'a..b..c@x.com',
      'a!@x.com',
      '',
      '   ',
      'director@',
    ])('rejects address: %s', (email) => {
      expect(() => validateMasterEmail(email)).toThrow(/valid email address/);
    });

    it('rejects an address over 254 characters', () => {
      const long = 'a'.repeat(250) + '@x.co';
      expect(() => validateMasterEmail(long)).toThrow(/valid email address/);
    });
  });

  describe('assertMasterName', () => {
    it('accepts a normal name and trims it', () => {
      expect(assertMasterName('  Diretora de Teste  ')).toBe('Diretora de Teste');
    });

    it('rejects an empty or whitespace-only name', () => {
      expect(() => assertMasterName('')).toThrow(/must not be empty/);
      expect(() => assertMasterName('   ')).toThrow(/must not be empty/);
    });

    it('rejects a name over 200 characters', () => {
      expect(() => assertMasterName('x'.repeat(201))).toThrow(/at most 200 characters/);
    });
  });

  describe('assertMasterPassword', () => {
    it('accepts a password between 12 and 128 characters', () => {
      expect(assertMasterPassword('a'.repeat(12))).toBe('a'.repeat(12));
      expect(assertMasterPassword('a'.repeat(128))).toBe('a'.repeat(128));
    });

    it('rejects a missing, short or oversized password', () => {
      expect(() => assertMasterPassword(undefined)).toThrow(/between 12 and 128/);
      expect(() => assertMasterPassword('')).toThrow(/between 12 and 128/);
      expect(() => assertMasterPassword('short')).toThrow(/between 12 and 128/);
      expect(() => assertMasterPassword('a'.repeat(129))).toThrow(/between 12 and 128/);
    });

    it('rejects the local development password', () => {
      expect(() => assertMasterPassword('JP2-Master-Dev-2026!')).toThrow(/local development password/);
    });
  });
});
