import Link from 'next/link';
import type { PublicEventSummary } from '../../lib/marketplace';
import { eventShortDate, priceLabel } from '../../lib/marketplace-format';

/**
 * Thematic events section — corridas, shows, festivais, experiências.
 * Shows only real API events. An empty section renders its own honest
 * empty state — never fills with fake events.
 */
export function MpThemeEvents({
  eyebrow,
  title,
  description,
  events,
  emptyText,
  href,
  moreLabel,
  imageClass,
}: {
  eyebrow: string;
  title: string;
  description: string;
  events: PublicEventSummary[] | null;
  emptyText: string;
  href?: string | undefined;
  moreLabel?: string | undefined;
  imageClass?: string | undefined;
}) {
  const list = (events ?? []).slice(0, 6);
  return (
    <section className="mp-section mp-stack" aria-labelledby={`theme-${title.replace(/\W+/g, '-').toLowerCase()}-title`}>
      <div className="mp-section-head">
        <div>
          <p className="mp-eyebrow">{eyebrow}</p>
          <h2 id={`theme-${title.replace(/\W+/g, '-').toLowerCase()}-title`}>{title}</h2>
        </div>
        <p>{description}</p>
      </div>
      {list.length === 0 ? (
        <div className={`mp-theme-empty${imageClass ? ` ${imageClass}` : ''}`} role="status">
          <h3>Nada por aqui ainda</h3>
          <p>{emptyText}</p>
          {href && <Link className="mp-btn mp-btn--outline" href={href}>{moreLabel ?? 'Explorar catálogo'}</Link>}
        </div>
      ) : (
        <>
          <div className="mp-featured">
            {list.map((event) => (
              <Link key={event.id} className="mp-ev" href={`/eventos/${event.slug}`}>
                <div className="mp-ev-banner">
                  {event.salePhase === 'sold_out' && <span className="mp-ev-flag">Esgotado</span>}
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
          {href && (
            <div className="mp-section-more">
              <Link className="mp-btn mp-btn--outline" href={href}>{moreLabel ?? 'Ver todos'}</Link>
            </div>
          )}
        </>
      )}
    </section>
  );
}
