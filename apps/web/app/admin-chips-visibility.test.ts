import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Regressão: `.mp-admin-nav-link small { display: none; }` (escopo global) escondía
 * os chips "Em breve"/"Sem permissão" no desktop. Os chips só podem sumir no
 * mobile (≤980px). Este teste trava a regra problemática, nunca a mobile.
 */
describe('sidebar chips — desktop visibility', () => {
  const css = readFileSync(
    fileURLToPath(new URL('./premium.css', import.meta.url)),
    'utf8',
  );

  it('does not hide the sidebar chips with an unconditional desktop rule', () => {
    // Chips ficam visíveis no desktop — nenhuma regra fora de @media pode escondê-los.
    // The unconditional (un-indented, line-start) desktop rule must be gone:
    const desktopRule = /^\.mp-admin-nav-link\s+small\s*\{\s*display:\s*none/m;
    expect(desktopRule.test(css)).toBe(false);
  });

  it('keeps the chip styles visible on desktop (rule outside media query)', () => {
    expect(css).toContain('.mp-admin-nav-link small { margin-left: auto;');
  });

  it('hides the chips only inside the mobile breakpoint media query (≤980px)', () => {
    const mobileQuery = css.match(/@media \(max-width: 980px\)[\s\S]*?\.mp-admin-nav-link small \{ display: none; \}/);
    expect(mobileQuery).not.toBeNull();
  });
});
