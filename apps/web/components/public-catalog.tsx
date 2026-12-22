'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PublicCatalogEvent } from '../lib/public-catalog';
import { fetchPublicCatalog } from '../lib/public-catalog';

export function PublicCatalog() {
  const [items, setItems] = useState<PublicCatalogEvent[]>([]);
  const [categories, setCategories] = useState<{ code: string; name: string }[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [categoryCode, setCategoryCode] = useState('');
  const [state, setState] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeRef = useRef(0);

  const load = useCallback(async (reset: boolean, cursor?: string) => {
    const requestId = ++activeRef.current;
    if (reset) setLoading(true); else setLoadingMore(true);
    setError(null);
    try {
      const result = await fetchPublicCatalog({
        q: submitted || undefined,
        categoryCode: categoryCode || undefined,
        state: state || undefined,
        cursor,
        limit: 24,
      });
      if (activeRef.current !== requestId) return;
      setItems((current) => (reset ? result.items : [...current, ...result.items]));
      setNextCursor(result.nextCursor);
      setCategories(result.categories);
    } catch (reason) {
      if (activeRef.current === requestId) {
        setError(reason instanceof Error ? reason.message : 'Erro ao carregar catálogo');
        setItems(reset ? [] : (current) => current);
      }
    } finally {
      if (activeRef.current === requestId) { setLoading(false); setLoadingMore(false); }
    }
  }, [submitted, categoryCode, state]);

  useEffect(() => { void load(true); }, [load]);

  return <main className="container">
    <nav className="actions" aria-label="Navegação"><Link href="/">Catálogo</Link><Link href="/pedidos">Meus pedidos</Link><Link href="/ingressos">Meus ingressos</Link></nav>
    <header className="hero">
      <p className="eyebrow">MASTERPLAY · INGRESSOS</p>
      <h1>Eventos disponíveis</h1>
      <p>Encontre e reserve seus ingressos para eventos de cultura, esportes, congressos e experiências.</p>
    </header>

    <form className="card form-grid inline" onSubmit={(event) => { event.preventDefault(); setSubmitted(query.trim()); }}>
      <label>Buscar<input aria-label="Buscar eventos" type="search" placeholder="Nome, cidade, categoria…" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <label>Categoria<select aria-label="Categoria" value={categoryCode} onChange={(event) => setCategoryCode(event.target.value)}>
        <option value="">Todas</option>
        {categories.map((category) => <option key={category.code} value={category.code}>{category.name}</option>)}
      </select></label>
      <label>Estado<input aria-label="Estado" placeholder="Ex.: GO" value={state} onChange={(event) => setState(event.target.value)} /></label>
      <button type="submit">Buscar</button>
    </form>

    {error && <p className="alert" role="alert">{error}</p>}
    {loading && items.length === 0 ? <p className="card">Carregando eventos…</p> : <>
      {items.length === 0 ? <section className="card"><h2>Nenhum evento encontrado</h2><p className="muted">Tente outro termo de busca ou limpe os filtros.</p></section> : <div className="catalog-grid">
        {items.map((event) => <Link className="event-card" key={event.id} href={`/eventos/${event.slug}`}>
          <p className="eyebrow">{event.category.name}{event.isFictitious ? ' · HOMOLOGAÇÃO' : ''}</p>
          <h2>{event.title}</h2>
          <p>{new Date(event.startsAt).toLocaleString('pt-BR', { dateStyle: 'full', timeStyle: 'short' })} · {event.venue.name}, {event.venue.city}/{event.venue.state}</p>
          <p className="muted">{event.description ?? 'Evento sem descrição.'}</p>
          <span className="eyebrow">Ver evento e reservar →</span>
        </Link>)}
      </div>}
      {nextCursor && <button className="secondary" disabled={loadingMore} onClick={() => void load(false, nextCursor)}>{loadingMore ? 'Carregando…' : 'Carregar mais eventos'}</button>}
    </>}
  </main>;
}
