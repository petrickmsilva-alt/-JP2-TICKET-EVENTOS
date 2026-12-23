import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicCatalog, type InitialCatalogFilters } from '../components/public-catalog';
import { FeaturedStrip } from '../components/featured-strip';
import { fetchFeaturedServer, fetchCategoriesServer } from '../lib/marketplace';

export const metadata: Metadata = {
  title: 'Eventos e ingressos',
  description: 'Encontre e reserve ingressos para shows, corridas, congressos, festas e experiências.',
  alternates: { canonical: '/' },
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
  return <main className="container">
    <FeaturedStrip events={featured?.items ?? []} />
    <nav className="actions" aria-label="Navegação">
      <Link href="/">Catálogo</Link>
      <Link href="/favoritos">Favoritos</Link>
      <Link href="/pedidos">Meus pedidos</Link>
      <Link href="/ingressos">Meus ingressos</Link>
    </nav>
    <PublicCatalog
      initialFilters={initialFilters}
      initialCategories={categories?.items ?? []}
    />
  </main>;
}
