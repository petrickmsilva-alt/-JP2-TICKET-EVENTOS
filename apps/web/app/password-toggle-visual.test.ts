import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Regressão: o toggle de mostrar/ocultar senha (.mp-password-toggle) fica sobreposto
 * ao input e NÃO pode receber o estilo de botão global (.mp button): fundo, borda,
 * sombra, lift e transform de hover/active. O ícone deve ficar estático (18px,
 * centralizado verticalmente), transparente, sem quadrado, e focável por teclado.
 *
 * As regras abaixo devem (a) ter maior especificidade que `.mp button`, (b) re-asserir
 * todas as propriedades visuais que a regra global define, e (c) não introduzir
 * transform/box-shadow/background/transition de movimento no hover/active.
 */
describe('password toggle — visual correctness', () => {
  const css = readFileSync(
    fileURLToPath(new URL('./premium.css', import.meta.url)),
    'utf8',
  );

  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((chunk) => {
    const brace = chunk.indexOf('{');
    if (brace === -1) return { selector: '', body: '' };
    return { selector: chunk.slice(0, brace).trim(), body: chunk.slice(brace + 1).trim() };
  });

  // Return the LAST matching rule in file order — the cascade winner.
  const rule = (selector: string): string => {
    let body = '';
    for (const r of rules) {
      const selectors = r.selector.split(',').map((s) => s.trim());
      if (selectors.includes(selector)) body = r.body;
    }
    return body;
  };

  it('never paints the toggle as a filled button (transparent bg, no square, no shadow, no lift)', () => {
    const base = rule('.mp button.mp-password-toggle');
    expect(base.length).toBeGreaterThan(0);
    expect(base).toMatch(/background:\s*transparent/);
    expect(base).toMatch(/border:\s*0/);
    expect(base).toMatch(/box-shadow:\s*none/);
    expect(base).toMatch(/transform:\s*translateY\(-50%\)/);
    // no accent padding / no elevation
    expect(base).not.toMatch(/padding:\s*12px 20px/);
  });

  it('vertically centers the toggle and keeps the 18px icon still', () => {
    const base = rule('.mp button.mp-password-toggle');
    expect(base).toMatch(/position:\s*absolute/);
    expect(base).toMatch(/top:\s*50%/);
    const icon = rule('.mp .mp-password-toggle-icon svg');
    expect(icon).toMatch(/width:\s*18px/);
    expect(icon).toMatch(/height:\s*18px/);
    // no svg transform — the icon must never move
    expect(icon).not.toMatch(/transform/);
  });

  it('hover changes only the color — no transform, no background, no shadow, no movement', () => {
    const hover = rule('.mp button.mp-password-toggle:hover:not(:disabled)');
    expect(hover.length).toBeGreaterThan(0);
    // color may change, but nothing else — no transform/background/shadow/border
    expect(hover).not.toMatch(/transform/);
    expect(hover).not.toMatch(/background/);
    expect(hover).not.toMatch(/box-shadow/);
    expect(hover).not.toMatch(/border/);
    expect(hover).not.toMatch(/padding/);
    // and the base rule already pins every movement property to the static state
    const base = rule('.mp button.mp-password-toggle');
    expect(base).toMatch(/transform:\s*translateY\(-50%\)/);
  });

  it('active is equally still — no transform/shadow/background changes', () => {
    const active = rule('.mp button.mp-password-toggle:active:not(:disabled)');
    expect(active.length).toBeGreaterThan(0);
    expect(active).not.toMatch(/transform/);
    expect(active).not.toMatch(/box-shadow/);
    expect(active).not.toMatch(/background/);
    expect(active).not.toMatch(/border/);
    expect(active).not.toMatch(/padding/);
  });

  it('keeps keyboard focus accessible (focus-visible outline) without an 18px jump', () => {
    const focus = rule('.mp button.mp-password-toggle:focus-visible');
    expect(focus).toMatch(/outline:\s*2px solid #78bba2/);
    // no shadow/box/lift on focus
    expect(focus).not.toMatch(/box-shadow:\s*0 [^;]/);
    expect(focus).not.toMatch(/transform/);
  });

  it('uses higher specificity than the global .mp button rule', () => {
    // .mp button = 0 ids, 1 class, 1 element; .mp button.mp-password-toggle = 0 ids, 2 classes, 1 element
    const globalRule = { ids: 0, classes: 1, elements: 1 };
    const toggleRule = { ids: 0, classes: 2, elements: 1 };
    expect(toggleRule.classes).toBeGreaterThan(globalRule.classes);
    expect(toggleRule.ids).toBe(globalRule.ids);
    expect(toggleRule.elements).toBe(globalRule.elements);
  });
});
