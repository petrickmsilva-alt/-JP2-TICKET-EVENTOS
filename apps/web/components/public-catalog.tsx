'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PublicEventSummary, PublicListFilters } from '../lib/marketplace';
import { fetchMarketplace, fetchMarketplaceCities } from '../lib/marketplace';
import { NewsletterForm } from './newsletter-form';

export interface InitialCatalogFilters {
  q?: string | undefined;
  categoryCode?: string | undefined;
  city?: string | undefined;
  state?: string | undefined;
  sort?: 'relevance' | 'date' | 'popularity' | undefined;
  freeOnly?: boolean | undefined;
  priceFrom?: string | undefined;
  priceTo?: string | undefined;
}

function reaisToCents(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim().replace(/\./g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return undefined;
  const reais = Number(trimmed);
  if (!Number.isFinite(reais) || reais < 0) return undefined;
  return Math.round(reais * 100);
}

function eventDate(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('pt-BR', { dateStyle: 'full', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
  } catch { return ''; }
}

function priceLabel(event: PublicEventSummary): string {
  if (event.salePhase === 'sold_out') return 'Esgotado';
  if (event.salePhase === 'closed') return 'Encerrado';
  if (event.salePhase === 'pre_sale') return 'Pré-venda';
  if (event.free) return 'Grátis';
  return `A partir de R$ ${(event.minPriceCents / 100).toFixed(2).replace('.', ',')}`;
}

function salePhaseLabel(event: PublicEventSummary): string {
  switch (event.salePhase) {
    case 'pre_sale': return 'Pré-venda';
    case 'sold_out': return 'Esgotado';
    case 'closed': return 'Encerrado';
    default: return event.isFeatured ? 'Em destaque' : 'Disponível';
  }
}

function replaceUrlParams(params: Record<string, string>) {
  if (typeof window === 'undefined') return;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) query.set(key, value);
  }
  const text = query.toString();
  const target = text ? `${window.location.pathname}?${text}` : window.location.pathname;
  window.history.replaceState(null, '', target);
}

export function PublicCatalog({
  initialFilters = {},
  initialCategories = [],
  hideHero = false,
}: {
  initialFilters?: InitialCatalogFilters;
  initialCategories?: { code: string; name: string; eventCount: number }[];
  hideHero?: boolean;
}) {
  const [query, setQuery] = useState(initialFilters.q ?? '');
  const [submitted, setSubmitted] = useState(initialFilters.q ?? '');
  const [categoryCode, setCategoryCode] = useState(initialFilters.categoryCode ?? '');
  const [city, setCity] = useState(initialFilters.city ?? '');
  const [state, setState] = useState(initialFilters.state ?? '');
  const [sort, setSort] = useState<'relevance' | 'date' | 'popularity'>(initialFilters.sort ?? 'relevance');
  const [freeOnly, setFreeOnly] = useState(initialFilters.freeOnly ?? false);
  const [priceFrom, setPriceFrom] = useState(initialFilters.priceFrom ?? '');
  const [priceTo, setPriceTo] = useState(initialFilters.priceTo ?? '');

  const [items, setItems] = useState<PublicEventSummary[]>([]);
  const [categories, setCategories] = useState(initialCategories);
  const [cities, setCities] = useState<{ city: string; state: string; eventCount: number }[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeRef = useRef(0);

  const priceFromCents = useMemo(() => reaisToCents(priceFrom), [priceFrom]);
  const priceToCents = useMemo(() => reaisToCents(priceTo), [priceTo]);

  // URL sync (shareable filters) — debounced replaceState, no page reload.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      replaceUrlParams({
        q: submitted || undefined,
        categoryCode: categoryCode || undefined,
        city: city || undefined,
        state: state || undefined,
        sort: sort !== 'relevance' ? sort : undefined,
        free: freeOnly ? '1' : undefined,
        priceFrom: priceFrom || undefined,
        priceTo: priceTo || undefined,
      } as Record<string, string>);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [submitted, categoryCode, city, state, sort, freeOnly, priceFrom, priceTo]);

  const load = useCallback(async (reset: boolean, cursor?: string) => {
    const requestId = ++activeRef.current;
    if (reset) setLoading(true); else setLoadingMore(true);
    setError(null);
    try {
      const filters: PublicListFilters = {
        q: submitted || undefined,
        categoryCode: categoryCode || undefined,
        city: city || undefined,
        state: state || undefined,
        sort,
        freeOnly: freeOnly || undefined,
        minPriceCents: priceFromCents,
        maxPriceCents: priceToCents,
        cursor,
        limit: 24,
      };
      const result = await fetchMarketplace(filters);
      if (activeRef.current !== requestId) return;
      setItems((current) => (reset ? result.items : [...current, ...result.items]));
      setNextCursor(result.nextCursor);
      setCategories(result.categories.length ? result.categories : initialCategories);
      setTotal(result.total ?? 0);
    } catch (reason) {
      if (activeRef.current === requestId) {
        setError(reason instanceof Error ? reason.message : 'Erro ao carregar catálogo');
        if (reset) setItems([]);
      }
    } finally {
      if (activeRef.current === requestId) { setLoading(false); setLoadingMore(false); }
    }
  }, [submitted, categoryCode, city, state, sort, freeOnly, priceFromCents, priceToCents, initialCategories]);

  useEffect(() => { void load(true); }, [load]);

  // Cities strip (for quick links) — fetch once.
  useEffect(() => {
    let active = true;
    fetchMarketplaceCities(12)
      .then((result) => { if (active) setCities(result.items ?? []); })
      .catch(() => { /* Cities are a navigation aid, never a blocker. */ });
    return () => { active = false; };
  }, []);

  const reset = () => {
    setQuery(''); setSubmitted(''); setCategoryCode(''); setCity(''); setState('');
    setSort('relevance'); setFreeOnly(false); setPriceFrom(''); setPriceTo('');
  };

  const hasFilters = Boolean(submitted || categoryCode || city || state || freeOnly || priceFromCents !== undefined || priceToCents !== undefined || sort !== 'relevance');

  return <>
    {!hideHero && <header className="hero">
      <p className="eyebrow">MASTERPLAY · INGRESSOS</p>
      <h1>Eventos disponíveis</h1>
      <p>Encontre e reserve seus ingressos para corridas, shows, congressos, gastronomia e experiências.</p>
    </header>}

    <form className="card form-grid inline marketplace-filters" onSubmit={(event) => { event.preventDefault(); setSubmitted(query.trim()); }}>
      <label>Buscar<input aria-label="Buscar eventos" type="search" placeholder="Nome, cidade, organizador…" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <label>Categoria<select aria-label="Categoria" value={categoryCode} onChange={(event) => setCategoryCode(event.target.value)}>
        <option value="">Todas</option>
        {categories.map((category) => <option key={category.code} value={category.code}>{category.name} ({category.eventCount})</option>)}
      </select></label>
      <label>Cidade<input aria-label="Cidade" placeholder="Ex.: Goiânia" value={city} onChange={(event) => setCity(event.target.value)} /></label>
      <label>Estado<input aria-label="Estado" placeholder="Ex.: GO" value={state} onChange={(event) => setState(event.target.value)} /></label>
      <label>Ordenar<select aria-label="Ordenar" value={sort} onChange={(event) => setSort(event.target.value as typeof sort)}>
        <option value="relevance">Relevância</option>
        <option value="date">Próximo acontecimento</option>
        <option value="popularity">Mais procurados</option>
      </select></label>
      <label>Preço mín.<input aria-label="Preço mínimo" type="text" placeholder="0,00" inputMode="decimal" value={priceFrom} onChange={(event) => setPriceFrom(event.target.value)} /></label>
      <label>Preço máx.<input aria-label="Preço máximo" type="text" placeholder="999,00" inputMode="decimal" value={priceTo} onChange={(event) => setPriceTo(event.target.value)} /></label>
      <label className="checkbox-label"><input type="checkbox" checked={freeOnly} onChange={(event) => setFreeOnly(event.target.checked)} /> Gratuito</label>
      <div className="actions">
        <button type="submit">Buscar</button>
        {hasFilters && <button type="button" className="secondary" onClick={reset}>Limpar filtros</button>}
      </div>
    </form>

    <aside aria-label="Navegação rápida" className="marketplace-side">
      <section><h2>Categorias</h2><ul>
        <li><Link href="/"><strong className={!categoryCode && !city && !state ? 'active' : undefined}>Todos</strong></Link></li>
        {categories.map((category) => <li key={category.code}><Link href={`/categorias/${encodeURIComponent(category.code)}`}>{category.name} <span className="muted">({category.eventCount})</span></Link></li>)}
      </ul></section>
      <section><h2>Cidades</h2>{cities.length === 0 ? <p className="muted">Carregando cidades…</p> : <ul>
        {cities.map((cityRow) => <li key={`${cityRow.city}-${cityRow.state}`}><Link href={`/?city=${encodeURIComponent(cityRow.city)}`}>{cityRow.city}/{cityRow.state} <span className="muted">({cityRow.eventCount})</span></Link></li>)}
      </ul>}</section>
    </aside>

    {error && <p className="alert" role="alert">{error}</p>}
    {loading && items.length === 0 ? <p className="card">Carregando eventos…</p> : <section aria-label="Resultados">
      <p className="muted">{total > 0 ? `${total.toLocaleString('pt-BR')} evento${total === 1 ? '' : 's'} encontrado${total === 1 ? '' : 's'}` : ''}</p>
      {items.length === 0 ? <section className="card"><h2>Nenhum evento encontrado</h2><p className="muted">Tente outro termo de busca ou limpe os filtros.</p></section> : <div className="catalog-grid">
        {items.map((event) => <Link className="event-card" key={event.id} href={`/eventos/${event.slug}`}>
          <p className="eyebrow">{event.isFictitious ? 'HOMOLOGAÇÃO · ' : ''}{event.category.name}</p>
          <h2>{event.title}</h2>
          <p>{eventDate(event.startsAt)}</p>
          <p className="muted">{event.venue.name} · {event.venue.city}/{event.venue.state}</p>
          <p className="price-line">{priceLabel(event)} <span className="muted">· {event.availableQuantity} disponível{event.availableQuantity === 1 ? '' : 's'}</span></p>
          <span className={`badge${event.salePhase === 'sold_out' || event.salePhase === 'closed' ? ' badge--muted' : ''}`}>{salePhaseLabel(event)}</span>
        </Link>)}
      </div>}
      {nextCursor && <button className="secondary" disabled={loadingMore} onClick={() => void load(false, nextCursor)}>{loadingMore ? 'Carregando…' : 'Carregar mais eventos'}</button>}
    </section>}

    <NewsletterForm />
  </>;
}
