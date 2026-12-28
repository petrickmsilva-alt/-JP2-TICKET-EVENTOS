import type { Metadata } from 'next';
import Link from 'next/link';
import { MpEventHero } from '../../../../components/premium/mp-event-hero';
import { EventCheckout } from '../../../../components/event-checkout';
import { EventShare } from '../../../../components/event-share';
import { EventVisitorTracker } from '../../../../components/event-visitor-tracker';
import { FavoriteButton } from '../../../../components/favorite-button';
import { fetchPublicEventServer } from '../../../../lib/public-server';
import { fetchMarketplaceServer } from '../../../../lib/marketplace';
import { eventDate, priceLabel, saleStatus as saleStatusFor } from '../../../../lib/marketplace-format';

function jsonLdFor(event: { title: string; description: string | null; startsAt: string; endsAt: string | null; timezone: string; venue: { name: string; city: string; state: string; countryCode: string } }) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: event.title,
    description: event.description ?? undefined,
    startDate: event.startsAt,
    endDate: event.endsAt ?? undefined,
    eventStatus: 'EventScheduled',
    eventAttendanceMode: 'OfflineEventAttendanceMode',
    eventTimeZone: event.timezone,
    location: {
      '@type': 'Place',
      name: event.venue.name,
      address: {
        '@type': 'PostalAddress',
        addressLocality: event.venue.city,
        addressRegion: event.venue.state,
        addressCountry: event.venue.countryCode,
      },
    },
    organizer: { '@type': 'Organization', name: 'Master PlayX' },
  };
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const event = await fetchPublicEventServer(slug);
  const description = event?.description ?? 'Ingressos e operação de eventos da Master PlayX.';
  const canonical = `/eventos/${event?.slug ?? slug}`;
  return {
    title: event?.title ?? 'Evento',
    description,
    alternates: { canonical },
    openGraph: {
      title: `${event?.title ?? 'Evento'} · Master PlayX`,
      description,
      type: 'website',
      locale: 'pt_BR',
      url: canonical,
      images: [{ url: '/media/brand/masterplayx-hero.jpg', width: 1672, height: 941, alt: 'Master PlayX — experiências que movimentam pessoas' }],
    },
    twitter: {
      card: 'summary',
      title: `${event?.title ?? 'Evento'} · Master PlayX`,
      description,
    },
  };
}

export default async function EventPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const event = await fetchPublicEventServer(slug);
  const jsonLd = event ? jsonLdFor({
    title: event.title, description: event.description, startsAt: event.startsAt, endsAt: event.endsAt,
    timezone: event.timezone, venue: { name: event.venue.name, city: event.venue.city, state: event.venue.state, countryCode: event.venue.countryCode },
  }) : null;

  const saleStatus = event ? saleStatusFor(event) : null;

  const relatedResponse = event
    ? await fetchMarketplaceServer({ categoryCode: event.category.code, sort: 'date', limit: 5 })
    : null;
  const related = (relatedResponse?.items ?? []).filter((item) => item.slug !== slug).slice(0, 4);

  return (
    <>
      <MpEventHero event={event ? {
        title: event.title,
        description: event.description,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        timezone: event.timezone,
        isFictitious: event.isFictitious,
        category: event.category,
        venue: event.venue,
      } : null} />
      <EventVisitorTracker slug={slug} />
      {jsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }}
        />
      )}

      {event && (
        <div className="mp-event-wrap">
          <article className="mp-event-main" aria-label="Informações do evento">
            <section className="mp-info-panel" aria-label="Detalhes do evento">
              <dl className="mp-info-grid">
                <div>
                  <dt>Início</dt>
                  <dd>{eventDate(event.startsAt, true)}</dd>
                </div>
                <div>
                  <dt>Local</dt>
                  <dd>{event.venue.name}</dd>
                </div>
                <div>
                  <dt>Cidade</dt>
                  <dd>{event.venue.city}/{event.venue.state}</dd>
                </div>
                <div>
                  <dt>Fuso horário</dt>
                  <dd>{event.timezone}</dd>
                </div>
                {event.endsAt && (
                  <div>
                    <dt>Término</dt>
                    <dd>{eventDate(event.endsAt)}</dd>
                  </div>
                )}
                {event.ageRating && (
                  <div>
                    <dt>Classificação</dt>
                    <dd>{event.ageRating}</dd>
                  </div>
                )}
              </dl>
            </section>

            <section className="mp-info-panel" aria-label="Sobre o evento">
              <h2>Sobre o evento</h2>
              {event.description ? <p>{event.description}</p> : <p className="mp-muted">Nenhuma descrição cadastrada para este evento.</p>}
            </section>

            {saleStatus && (
              <section className="mp-info-panel" aria-label="Disponibilidade e vendas">
                <h2>Disponibilidade e vendas</h2>
                <p>
                  <strong className={`mp-sale-status mp-sale-status--${saleStatus.key}`}>{saleStatus.title}</strong>
                  <span> {saleStatus.detail}</span>
                </p>
                <p className="mp-muted">Ingressos e lotes estão disponíveis na reserva ao lado — os valores e a disponibilidade exata vêm do servidor no checkout, nunca de um estoque local.</p>
              </section>
            )}

            <section className="mp-info-panel mp-info-panel--note" aria-label="Compra e pagamento">
              <h2>Compra e pagamento</h2>
              <p>Ingressos e inscrições são reservados com checkout protegido — a confirmação é feita no servidor, nunca pelo navegador. Em homologação, nenhuma cobrança real é realizada.</p>
            </section>
          </article>

          <aside className="mp-event-sidebar" aria-label="Compra do ingresso">
            <EventCheckout slug={slug} />
            {event.isFictitious && (
              <p className="mp-muted">Evento de homologação — ambiente de teste, sem cobrança real.</p>
            )}
          </aside>
        </div>
      )}

      {event && (
        <>
          <EventShare slug={event.slug} title={event.title} />
          <FavoriteButton eventId={event.id} />
        </>
      )}

      {related.length > 0 && (
        <section className="mp-section mp-stack" aria-labelledby="mp-related-title">
          <div className="mp-section-head">
            <div>
              <p className="mp-eyebrow">Relacionados</p>
              <h2 id="mp-related-title">Eventos relacionados</h2>
            </div>
            <p>Mais eventos da mesma categoria.</p>
          </div>
          <div className="mp-featured">
            {related.map((relatedEvent) => (
              <Link key={relatedEvent.id} className="mp-ev" href={`/eventos/${relatedEvent.slug}`}>
                <div className="mp-ev-banner">
                  <time dateTime={relatedEvent.startsAt}>{eventDate(relatedEvent.startsAt)}</time>
                </div>
                <div className="mp-ev-body">
                  <span className="mp-ev-cat">{relatedEvent.category.name}</span>
                  <h3 className="mp-ev-title">{relatedEvent.title}</h3>
                  <p className="mp-ev-meta">{relatedEvent.venue.city}/{relatedEvent.venue.state}</p>
                </div>
                <div className="mp-ev-foot">
                  <span className="mp-ev-price">{priceLabel(relatedEvent)}</span>
                  <span className="mp-ev-cta">Detalhes →</span>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
