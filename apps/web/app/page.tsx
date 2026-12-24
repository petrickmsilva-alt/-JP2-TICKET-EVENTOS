import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicCatalog, type InitialCatalogFilters } from '../components/public-catalog';
import { NewsletterForm } from '../components/newsletter-form';
import { MpHero } from '../components/premium/mp-hero';
import { MpCategories } from '../components/premium/mp-categories';
import { MpFeatured } from '../components/premium/mp-featured';
import { MpInstitutional, MpOrganizersCta } from '../components/premium/mp-sections';
import { fetchFeaturedServer, fetchCategoriesServer } from '../lib/marketplace';

export const metadata: Metadata = {
  title: 'Eventos e experiências',
  description: 'Corridas, shows, festivais, congressos e experiências em Goiânia e em todo o Brasil. Inscreva-se com segurança.',
  alternates: { canonical: '/' },
  openGraph: {
    title: 'Master PlayX · Eventos e experiências',
    description: 'Corridas, shows, festivais, congressos e experiências.',
    url: '/',
    type: 'website',
  },
};

interface CatalogSearchParams {
  [key: string]: string | string[] | undefined;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function parseInitialFilters(searchParams: CatalogSearchParams): InitialCatalogFilters {
  const sort = first(searchParams.sort);
  return {
    q: first(searchParams.q)?.trim() || undefined,
    categoryCode: first(searchParams.categoryCode)?.trim().toUpperCase() || undefined,
    city: first(searchParams.city)?.trim() || undefined,
    state: first(searchParams.state)?.trim().toUpperCase() || undefined,
    sort: sort === 'date' || sort === 'popularity' || sort === 'relevance' ? sort : 'relevance',
    freeOnly: first(searchParams.free) === '1',
    priceFrom: first(searchParams.priceFrom) || undefined,
    priceTo: first(searchParams.priceTo) || undefined,
  };
}

export default async function HomePage({ searchParams }: { searchParams: Promise<CatalogSearchParams> }) {
  const params = await searchParams;
  const initialFilters = parseInitialFilters(params);
  const [featured, categories] = await Promise.all([fetchFeaturedServer(), fetchCategoriesServer()]);
  const eventCounts: Record<string, number> = {};
  for (const category of categories?.items ?? []) eventCounts[category.code] = category.eventCount;
  const featuredEvents = featured?.items ?? [];

  return (
    <main>
      <MpHero featuredCount={featuredEvents.length} />

      <MpCategories eventCounts={eventCounts} />

      <MpFeatured events={featuredEvents} />

      <section className="mp-section mp-stack" id="catalogo" aria-labelledby="mp-catalog-title">
        <div className="mp-section-head">
          <div>
            <p className="mp-eyebrow">Catálogo</p>
            <h2 id="mp-catalog-title">Explore eventos</h2>
          </div>
          <p>
            Busca, filtros combináveis, ordenação e estados de vazio — o catálogo é a porta de entrada do público.{' '}
            <Link href="/#catalogo" style={{ color: 'var(--mp-accent)' }}>Compartilhe a URL para reusar os filtros</Link>
          </p>
        </div>
        <PublicCatalog hideHero initialFilters={initialFilters} initialCategories={categories?.items ?? []} />
      </section>

      <MpInstitutional />

      <MpOrganizersCta />

      <section className="mp-section" aria-labelledby="mp-newsletter-title">
        <div className="mp-panel">
          <p className="mp-eyebrow">Novidades</p>
          <h2 id="mp-newsletter-title" style={{ marginTop: 10 }}>Receba novidades e ofertas</h2>
          <p>Nenhum envio ocorre sem consentimento explícito. Você pode descadastrar a qualquer momento.</p>
          <div className="mp-stack">
            <NewsletterForm compact />
          </div>
        </div>
      </section>
    </main>
  );
}
