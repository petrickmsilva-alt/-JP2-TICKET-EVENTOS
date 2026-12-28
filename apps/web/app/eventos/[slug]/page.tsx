import type { Metadata } from 'next';
import { MpEventHero } from '../../../components/premium/mp-event-hero';
import { EventCheckout } from '../../../components/event-checkout';
import { EventShare } from '../../../components/event-share';
import { EventVisitorTracker } from '../../../components/event-visitor-tracker';
import { FavoriteButton } from '../../../components/favorite-button';
import { fetchPublicEventServer } from '../../../lib/public-server';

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
  return (
    <>
      <MpEventHero event={event ? {
        title: event.title,
        description: event.description,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        timezone: event.timezone,
        category: event.category,
        venue: event.venue,
      } : null} />
      <EventVisitorTracker slug={slug} />
      <EventCheckout slug={slug} />
      {jsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }}
        />
      )}
      {event && <FavoriteButton eventId={event.id} />}
      {event && <EventShare slug={event.slug} title={event.title} />}
    </>
  );
}
