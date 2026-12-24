import { describe, expect, it } from 'vitest';
import { CATEGORY_TILES, tileHref } from './categories';

describe('category tiles', () => {
  it('links every tile to a real backend category code, or marks it disabled', () => {
    for (const tile of CATEGORY_TILES) {
      if (tile.disabled) {
        expect(tileHref(tile)).toBeUndefined();
        expect(tile.description.toLowerCase()).toContain('breve');
      } else {
        expect(tile.code).toBeTruthy();
        expect(tileHref(tile)).toBe(`/categorias/${tile.code}`);
        expect(tileHref(tile)).toMatch(/^\/categorias\//);
      }
    }
  });

  it('has no duplicate tile names', () => {
    const names = CATEGORY_TILES.map((tile) => tile.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('represents the full requested category set, with Cultura honestly disabled', () => {
    const names = CATEGORY_TILES.map((tile) => tile.name);
    expect(names).toContain('Corridas');
    expect(names).toContain('Shows');
    expect(names).toContain('Festivais');
    expect(names).toContain('Esportes');
    expect(names).toContain('Congressos');
    expect(names).toContain('Experiências');
    expect(names).toContain('Cultura');
    const cultura = CATEGORY_TILES.find((tile) => tile.name === 'Cultura');
    expect(cultura?.disabled).toBe(true);
    expect(tileHref(cultura!)).toBeUndefined();
  });

  it('refuses to fabricate hrefs for disabled tiles via queryString', () => {
    const disabled = CATEGORY_TILES.find((tile) => tile.disabled);
    expect(tileHref(disabled ?? ({} as typeof CATEGORY_TILES[0]))).toBeUndefined();
  });
});
