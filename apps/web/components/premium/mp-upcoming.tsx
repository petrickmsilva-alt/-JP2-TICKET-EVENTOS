import Link from 'next/link';
import type { PublicEventSummary } from '../../lib/marketplace';
import { eventShortDate, priceLabel } from '../../lib/marketplace-format';

/**
 * "Próximos eventos" — real API events sorted by start date, up to 8.
 * Empty state is honest: nothing invented to fill the grid.
 */
export function MpUpcoming({ events, emptyText }: { events: PublicEventSummary[] | null; emptyText?: string }) {
  const now = Date.now();
  const list = (events ?? [])
    .filter((event) => new Date(event.startsAt).getTime() >= now)
    .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())
    .slice(0, 8);
  return (
    <section className="mp-section mp-stack mp-upcoming" aria-labelledby="mp-upcoming-title">
      <div className="mp-section-head">
        <div>
          <p className="mp-eyebrow">Calendário</p>
          <h2 id="mp-upcoming-title">Próximos eventos</h2>
        </div>
        <p>Eventos publicados e pela frente — data, cidade, preço e disponibilidade.</p>
      </div>
      {list.length === 0 ? (
        <div className="mp-upcoming-empty" role="status">
          <p>{emptyText ?? 'Nenhum evento publicado com data futura no catálogo ainda. O calendário cresce com a publicação.'}</p>
          <Link className="mp-btn" href="/#catalogo">Explorar catálogo</Link>
        </div>
      ) : (
        <>
          <ol className="mp-upcoming-list">
            {list.map((event) => (
              <li key={event.id}>
                <Link className="mp-upcoming-item" href={`/eventos/${event.slug}`}>
                  <span className="mp-upcoming-date"><time dateTime={event.startsAt}>{eventShortDate(event.startsAt)}</time></span>
                  <span className="mp-upcoming-body">
                    <span className="mp-upcoming-cat">{event.isFictitious ? 'Homologação · ' : ''}{event.category.name}</span>
                    <span className="mp-upcoming-title">{event.title}</span>
                    <span className="mp-upcoming-meta">{event.venue.name} · {event.venue.city}/{event.venue.state}</span>
                  </span>
                  <span className="mp-upcoming-price">{priceLabel(event)}</span>
                </Link>
              </li>
            ))}
          </ol>
          <div className="mp-section-more">
            <Link className="mp-btn mp-btn--outline" href="/#catalogo">Ver calendário completo</Link>
          </div>
        </>
      )}
    </section>
  );
}
