import Link from 'next/link';
import { CATEGORY_TILES, tileHref, type CategoryTile } from './categories';

/**
 * Category navigation strip. Honest mapping: every tile links to a real category
 * code in the catalog, or is visibly disabled ("Em breve") when the backend has
 * no such category yet — nothing is faked.
 */
export function MpCategories({ eventCounts = {} }: { eventCounts?: Record<string, number> }) {
  return (
    <section className="mp-section mp-stack" id="categorias" aria-labelledby="mp-cats-title">
      <div className="mp-section-head">
        <div>
          <p className="mp-eyebrow">Categorias</p>
          <h2 id="mp-cats-title">O que você quer viver?</h2>
        </div>
        <p>Escolha pela experiência, não por rótulos: corridas, palcos, festivais e mais.</p>
      </div>
      <div className="mp-cats" role="list">
        {CATEGORY_TILES.map((tile) => {
          const count = tile.code ? eventCounts[tile.code] ?? 0 : 0;
          const href = tileHref(tile);
          const isSports = tile.code === 'ESPORTES';
          const body = (
            <>
              <span className="mp-cat-icon" aria-hidden="true">{tile.icon}</span>
              <h3>{tile.name}</h3>
              <p>{tile.description}{count > 0 ? ` · ${count} evento${count === 1 ? '' : 's'}` : ''}</p>
              {tile.disabled && <span className="mp-cat-soon">Em breve</span>}
            </>
          );
          return href ? (
            <Link
              key={tile.name}
              className={`mp-cat${isSports ? ' mp-cat--sports' : ''}`}
              href={href}
              role="listitem"
            >
              {body}
            </Link>
          ) : (
            <div key={tile.name} className="mp-cat is-disabled" role="listitem" aria-disabled="true">{body}</div>
          );
        })}
      </div>
    </section>
  );
}

export type { CategoryTile };
