import { describe, expect, it } from 'vitest';
import { CATEGORY_TILES, tileHref } from './categories';

describe('category tiles', () => {
  it('links every enabled tile to its own backend category, disabled tiles to nothing', () => {
    for (const tile of CATEGORY_TILES) {
      if (tile.disabled) {
        expect(tileHref(tile)).toBeUndefined();
      } else {
        expect(tile.code).toBeTruthy();
        expect(tileHref(tile)).toBe(`/categorias/${tile.code}`);
      }
    }
  });

  it('never maps two different tiles to the same category code', () => {
    const codes = CATEGORY_TILES.filter((tile) => tile.code && !tile.disabled).map((tile) => tile.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('represents the backend categories 1:1, with Cultura honestly disabled', () => {
    const enabled = CATEGORY_TILES.filter((tile) => !tile.disabled);
    expect(enabled.map((tile) => tile.code)).toEqual(['GENERAL', 'ESPORTES', 'SHOWS', 'CONGRESSOS', 'EXPERIENCIAS']);
    const cultura = CATEGORY_TILES.find((tile) => tile.name === 'Cultura');
    expect(cultura?.disabled).toBe(true);
    expect(tileHref(cultura!)).toBeUndefined();
  });

  it('has no duplicate tile names', () => {
    const names = CATEGORY_TILES.map((tile) => tile.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
