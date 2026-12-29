import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Regressão: chips "Em breve"/"Sem permissão" na sidebar devem permanecer
 * visíveis — no desktop na sidebar canônica e no mobile dentro da drawer
 * (que mostra os mesmos rótulos). A regra que escondía os chips é proibida.
 */
describe('sidebar chips — always visible', () => {
  const css = readFileSync(
    fileURLToPath(new URL('./premium.css', import.meta.url)),
    'utf8',
  );

  it('never hides the sidebar chips — no display:none rule for .mp-admin-nav-link small anywhere', () => {
    const rule = /\.mp-admin-nav-link\s+small\s*\{[^}]*display:\s*none/;
    expect(rule.test(css)).toBe(false);
  });

  it('keeps the chip styles visible (rule without display:none)', () => {
    expect(css).toContain('.mp-admin-nav-link small { margin-left: auto;');
  });
});
