/**
 * Category tiles for the public experience. Every tile either links to a real
 * category code in the catalog backend, or is explicitly marked as disabled —
 * nothing is faked.
 */
export interface CategoryTile {
  code?: string | undefined;
  name: string;
  description: string;
  icon: string;
  disabled?: boolean | undefined;
}

export const CATEGORY_TILES: CategoryTile[] = [
  { code: 'ESPORTES', name: 'Corridas', description: 'Circuitos e corridas de rua', icon: '🏃' },
  { code: 'SHOWS', name: 'Shows', description: 'Palco e experiências sonoras', icon: '🎤' },
  { code: 'SHOWS', name: 'Festivais', description: 'Mostras, festas e jornadas', icon: '🎪' },
  { code: 'ESPORTES', name: 'Esportes', description: 'Circuitos e competições esportivas', icon: '⚽' },
  { code: 'CONGRESSOS', name: 'Congressos', description: 'Conhecimento, redes e educação', icon: '📚' },
  { code: 'EXPERIENCIAS', name: 'Experiências', description: 'Feiras, imersão e momentos únicos', icon: '✨' },
  { code: undefined, name: 'Cultura', description: 'Em breve', icon: '🎭', disabled: true },
];

export function tileHref(tile: CategoryTile): string | undefined {
  if (!tile.code || tile.disabled) return undefined;
  return `/categorias/${encodeURIComponent(tile.code)}`;
}
