import Link from 'next/link';
import type { PublicEventSummary } from '../../lib/marketplace';
import { eventShortDate, priceLabel } from '../../lib/marketplace-format';

/** Premium "Eventos em destaque" grid. SSR-friendly, never fakes events. */
export function MpFeatured({ events }: { events: PublicEventSummary[] }) {
  const featured = events.slice(0, 6);
  return (
    <section className="mp-section" aria-labelledby="mp-featured-title">
      <div className="mp-section-head">
        <div>
          <p className="mp-eyebrow">Em destaque</p>
          <h2 id="mp-featured-title">Eventos em evidência</h2>
        </div>
        <p>Programas selecionados do calendário de 2027 — corridas, shows e experiências reunidos em um único lugar.</p>
      </div>
      {featured.length === 0 ? (
        <div className="mp-ev mp-ev--empty" role="status">
          <p>Os destaques aparecerão aqui assim que o catálogo for atualizado.</p>
        </div>
      ) : (
        <div className="mp-featured">
          {featured.map((event) => (
            <Link key={event.id} className="mp-ev" href={`/eventos/${event.slug}`}>
              <div className="mp-ev-banner">
                {event.isFeatured && <span className="mp-ev-flag">Destaque</span>}
                <time dateTime={event.startsAt}>{eventShortDate(event.startsAt)}</time>
              </div>
              <div className="mp-ev-body">
                <span className="mp-ev-cat">{event.isFictitious ? 'Homologação · ' : ''}{event.category.name}</span>
                <h3 className="mp-ev-title">{event.title}</h3>
                <p className="mp-ev-meta">{event.venue.name} · {event.venue.city}/{event.venue.state}</p>
              </div>
              <div className="mp-ev-foot">
                <span className="mp-ev-price">{priceLabel(event)}</span>
                <span className="mp-ev-cta">Detalhes →</span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
