import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { fetchOrganizerServer } from '../../../../lib/marketplace';

function eventDate(iso: string): string {
  try {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full' });
  } catch { return ''; }
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  if (!isUuid(id)) return { title: 'Organizador', robots: { index: false, follow: false } };
  const organizer = await fetchOrganizerServer(id);
  if (!organizer) return { title: 'Organizador', robots: { index: false, follow: false } };
  const description = `Eventos publicados por ${organizer.name}: próximos eventos e histórico de apresentações.`;
  return {
    title: organizer.name,
    description,
    alternates: { canonical: `/organizadores/${organizer.id}` },
    openGraph: { title: `${organizer.name} · Masterplay`, description, type: 'website', locale: 'pt_BR', url: `/organizadores/${organizer.id}` },
    twitter: { card: 'summary', title: `${organizer.name} · Masterplay`, description },
  };
}

export default async function OrganizerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const organizer = await fetchOrganizerServer(id, 24);
  if (!organizer) notFound();
  const upcoming = organizer.events.filter((event) => new Date(event.startsAt).getTime() > Date.now());
  const past = organizer.events.filter((event) => new Date(event.startsAt).getTime() <= Date.now());
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: organizer.name,
    ...(organizer.tradeName ? { alternateName: organizer.tradeName } : {}),
  };
  return (
    <main className="container">
      <nav className="actions" aria-label="Navegação"><Link href="/">Catálogo</Link><Link href="/ingressos">Meus ingressos</Link></nav>
      <header className="hero">
        <p className="eyebrow">{organizer.isFictitious ? 'HOMOLOGAÇÃO · ' : ''}ORGANIZADOR</p>
        <h1>{organizer.name}</h1>
        <p>{organizer.publishedEventsCount} evento{organizer.publishedEventsCount === 1 ? '' : 's'} publicado{organizer.publishedEventsCount === 1 ? '' : 's'} · {organizer.upcomingEventsCount} próximo{organizer.upcomingEventsCount === 1 ? '' : 's'}</p>
      </header>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }} />
      {organizer.events.length === 0
        ? <section className="card"><h2>Nenhum evento publicado ainda</h2></section>
        : <>
          {upcoming.length > 0 && <section aria-labelledby="upcoming-title"><h2 id="upcoming-title">Próximos eventos</h2><div className="catalog-grid">
            {upcoming.map((event) => <Link className="event-card" key={event.id} href={`/eventos/${event.slug}`}>
              <p className="eyebrow">{event.category.name}</p>
              <h3>{event.title}</h3>
              <p className="muted">{eventDate(event.startsAt)} · {event.venue.city}/{event.venue.state}</p>
              <span className="eyebrow">{event.free ? 'Grátis' : `A partir de R$ ${(event.minPriceCents / 100).toFixed(2).replace('.', ',')}`}</span>
            </Link>)}
          </div></section>}
          {past.length > 0 && <section aria-labelledby="past-title" className="muted-section"><h2 id="past-title">Histórico público</h2><div className="catalog-grid">
            {past.map((event) => <Link className="event-card" key={event.id} href={`/eventos/${event.slug}`}>
              <p className="eyebrow">{event.category.name}</p>
              <h3>{event.title}</h3>
              <p className="muted">{eventDate(event.startsAt)} · {event.venue.city}/{event.venue.state}</p>
            </Link>)}
          </div></section>}
        </>}
    </main>
  );
}

export function generateStaticParams() {
  return [];
}
