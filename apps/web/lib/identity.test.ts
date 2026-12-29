import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INSTITUTIONAL_HEADER_IDENTITY } from './identity';

describe('institutional header identity', () => {
  it('presents the Director of Master PlayX role, not a personal name', () => {
    expect(INSTITUTIONAL_HEADER_IDENTITY.title).toBe('Diretor Master PlayX');
    expect(INSTITUTIONAL_HEADER_IDENTITY.title).toContain('Master PlayX');
  });

  it('keeps the institutional contact email', () => {
    expect(INSTITUTIONAL_HEADER_IDENTITY.email).toBe('contato@masterplayx.com.br');
    expect(INSTITUTIONAL_HEADER_IDENTITY.email).toMatch(/@masterplayx\.com\.br$/);
  });

  it('is wired in the app header — never the personal session name/email', () => {
    // Regression guard: the presentation layer must route the institutional
    // identity through AdminShell (page title + subtitle + user block), keeping
    // the personal name out of the header. Personal identity stays in the
    // security/session identity data instead.
    const source = readFileSync(
      fileURLToPath(new URL('../components/jp2-app.tsx', import.meta.url)),
      'utf8',
    );
    expect(source).toContain('INSTITUTIONAL_HEADER_IDENTITY.title');
    expect(source).toContain('INSTITUTIONAL_HEADER_IDENTITY.email');
    expect(source).not.toContain('title={session.user.fullName}');
    expect(source).not.toContain('subtitle={session.user.email}');
    expect(source).not.toContain('fullName: session.user.fullName');
  });
});
