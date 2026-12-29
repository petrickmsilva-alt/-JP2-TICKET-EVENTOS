// Mission 3 — strict target validation for the legacy placeholder retirement.
import { describe, expect, it } from 'vitest';
import { assertLegacyRetirementTarget } from './homologacao-retire-legacy';
import { legacyHomologacaoMasterEmail } from './homologacao-config';

describe('legacy placeholder retirement — strict target identity', () => {
  it('accepts the placeholder constant, trimmed and lowercased', () => {
    expect(assertLegacyRetirementTarget('master@masterplay.local')).toBe(legacyHomologacaoMasterEmail);
    expect(assertLegacyRetirementTarget('  MASTER@MASTERPLAY.LOCAL  ')).toBe(legacyHomologacaoMasterEmail);
  });

  it('defaults to the placeholder constant when no explicit target is given', () => {
    expect(assertLegacyRetirementTarget(undefined)).toBe(legacyHomologacaoMasterEmail);
  });

  // Any other identity — the official director, the synthetic users or any
  // other address — must abort with no changes.
  it.each([
    'contato@masterplayx.com.br',
    'operator@masterplay.local',
    'approver@masterplay.local',
    'publisher@masterplay.local',
    'admin@example.com',
    'master@masterplay.com',
    'master@masterplay.local.evil.example',
  ])('rejects non-placeholder target: %s', (email) => {
    expect(() => assertLegacyRetirementTarget(email)).toThrow(/must equal the legacy placeholder/);
  });

  it.each([
    'not-an-email',
    '@masterplay.local',
    'master@masterplay',
    '',
    '   ',
    'master@masterplay.local ' + 'a'.repeat(300),
  ])('rejects an invalid target: %s', (email) => {
    expect(() => assertLegacyRetirementTarget(email)).toThrow(/valid email address/);
  });
});
