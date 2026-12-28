import Link from 'next/link';
import { eventDate } from '../../lib/marketplace-format';

interface EventHeroData {
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  timezone: string;
  isFictitious?: boolean;
  category: { code: string; name: string };
  venue: { name: string; city: string; state: string; countryCode: string };
}

/** Premium hero for the event detail page (server-rendered, real catalog data). */
export function MpEventHero({ event }: { event: (EventHeroData & { isFictitious?: boolean }) | null }) {
  if (!event) {
    return (
      <section className="mp-event-hero" aria-labelledby="mp-event-title">
        <div className="mp-hero-bg" aria-hidden="true" />
        <div className="mp-event-hero-inner">
          <p className="mp-eyebrow">Evento</p>
          <h1 id="mp-event-title">Evento não encontrado</h1>
          <p className="mp-event-desc">Este endereço não corresponde a um evento ativo no catálogo.</p>
          <p><Link href="/" className="mp-btn">Voltar ao catálogo</Link></p>
        </div>
      </section>
    );
  }
  const date = eventDate(event.startsAt, true);
  return (
    <section className="mp-event-hero" aria-labelledby="mp-event-title">
      <div className="mp-hero-bg" aria-hidden="true" />
      <div className="mp-event-hero-inner">
        <div className="mp-event-hero-top">
          <p className="mp-eyebrow">{event.category.name}</p>
          {event.isFictitious && <span className="mp-event-chip" aria-label="Homologação">Homologação</span>}
        </div>
        <h1 id="mp-event-title">{event.title}</h1>
        <div className="mp-event-meta">
          <time dateTime={event.startsAt}>{date}</time>
          <span className="mp-dot-sep" aria-hidden="true">·</span>
          <span>{event.venue.name}</span>
          <span className="mp-dot-sep" aria-hidden="true">·</span>
          <span>{event.venue.city}/{event.venue.state}</span>
        </div>
        {event.description && <p className="mp-event-desc">{event.description}</p>}
        <nav className="mp-hero-links" aria-label="Links do evento">
          <a href="#checkout" className="mp-btn">Comprar ingressos ↓</a>
          <Link className="mp-btn mp-btn--outline" href="/#catalogo">Voltar ao catálogo</Link>
        </nav>
      </div>
    </section>
  );
}
