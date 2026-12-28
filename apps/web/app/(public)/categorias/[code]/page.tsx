import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { fetchCategoriesServer, fetchMarketplaceServer } from '../../../../lib/marketplace';

function eventDate(iso: string): string {
  try {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full' });
  } catch { return ''; }
}

export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const { code } = await params;
  const categories = await fetchCategoriesServer();
  const category = (categories?.items ?? []).find((item) => item.code.toUpperCase() === decodeURIComponent(code).toUpperCase());
  if (!category) return { title: 'Categoria', robots: { index: false, follow: false } };
  const description = `Eventos da categoria ${category.name}: corridas, shows, festivais, congressos e experiências na Master PlayX.`;
  return {
    title: `Categoria ${category.name}`,
    description,
    alternates: { canonical: `/categorias/${category.code}` },
    openGraph: { title: `${category.name} · Master PlayX`, description, type: 'website', locale: 'pt_BR', url: `/categorias/${category.code}` },
  };
}

export default async function CategoryPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const upper = decodeURIComponent(code).toUpperCase();
  const [categories, events] = await Promise.all([fetchCategoriesServer(), fetchMarketplaceServer({ categoryCode: upper, limit: 24, sort: 'date' })]);
  const category = (categories?.items ?? []).find((item) => item.code.toUpperCase() === upper);
  if (!category || !events) notFound();
  const filtered = events.items;
  return (
    <main className="container">
      <nav className="actions" aria-label="Navegação"><Link href="/">Catálogo</Link></nav>
      <header className="hero">
        <p className="eyebrow">CATEGORIA</p>
        <h1>{category.name}</h1>
        <p>{category.eventCount} evento{category.eventCount === 1 ? '' : 's'} nesta categoria.</p>
      </header>
      {filtered.length === 0 ? <section className="card"><h2>Nenhum evento nesta categoria ainda</h2><p className="muted">Tente outra categoria ou volte ao catálogo.</p></section> : <div className="catalog-grid">
        {filtered.map((event) => <Link className="event-card" key={event.id} href={`/eventos/${event.slug}`}>
          <p className="eyebrow">{event.isFictitious ? 'HOMOLOGAÇÃO · ' : ''}{event.category.name}</p>
          <h3>{event.title}</h3>
          <p className="muted">{eventDate(event.startsAt)} · {event.venue.city}/{event.venue.state}</p>
          <p className="eyebrow">{event.free ? 'Grátis' : `A partir de R$ ${(event.minPriceCents / 100).toFixed(2).replace('.', ',')}`}</p>
        </Link>)}
      </div>}
    </main>
  );
}

export function generateStaticParams() {
  return [];
}
