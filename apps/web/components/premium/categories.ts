/**
 * Category tiles for the public experience. Every tile either links to a real
 * category code in the catalog backend (names match the backend exactly), or is
 * explicitly marked as disabled — nothing is faked.
 */
export interface CategoryTile {
  code?: string | undefined;
  name: string;
  description: string;
  icon: string;
  disabled?: boolean | undefined;
}

export const CATEGORY_TILES: CategoryTile[] = [
  { code: 'GENERAL', name: 'Eventos em geral', description: 'Programação completa da Master PlayX', icon: '🎟️' },
  { code: 'ESPORTES', name: 'Esportes e corridas', description: 'Corridas, circuitos e competições esportivas', icon: '🏃' },
  { code: 'SHOWS', name: 'Shows e festivais', description: 'Palco, shows e festivais', icon: '🎤' },
  { code: 'CONGRESSOS', name: 'Congressos e cursos', description: 'Conhecimento, redes e educação', icon: '📚' },
  { code: 'EXPERIENCIAS', name: 'Feiras e experiências', description: 'Feiras, imersões e momentos únicos', icon: '✨' },
  { code: undefined, name: 'Cultura', description: 'Em breve', icon: '🎭', disabled: true },
];

export function tileHref(tile: CategoryTile): string | undefined {
  if (!tile.code || tile.disabled) return undefined;
  return `/categorias/${encodeURIComponent(tile.code)}`;
}
