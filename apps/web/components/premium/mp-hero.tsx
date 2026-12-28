'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

/**
 * Premium hero: headline, commerce subtitle, search and city filter.
 * The search navigates to the catalog with `?q=` (shareable URL), so the
 * discovery surface is a real query, not a visual effect.
 */
export function MpHero({ featuredCount = 0, stats = { categories: 0, upcoming: 0 } }: { featuredCount?: number; stats?: { categories: number; upcoming: number } }) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [city, setCity] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    const search = query.trim();
    const params = new URLSearchParams();
    if (search) params.set('q', search);
    if (city.trim()) params.set('city', city.trim());
    const suffix = params.toString();
    router.push(`/${suffix ? `?${suffix}` : ''}`);
  }

  return (
    <section className="mp-hero" aria-labelledby="mp-hero-title">
      <div className="mp-hero-bg mp-hero-bg--corrida" aria-hidden="true" />
      <div className="mp-hero-inner">
        <p className="mp-eyebrow mp-rise">Master PlayX · Marketplace de eventos</p>
        <h1 id="mp-hero-title" className="mp-rise mp-rise--delay-1">
          Experiências que <span className="accent">movimentam</span> pessoas.
        </h1>
        <p className="mp-hero-sub mp-rise mp-rise--delay-2">
          Corridas, shows, festivais, congressos e experiências para toda a cidade.
          <strong> Explore, escolha e garanta sua vaga</strong> — sem intermediários,
          com checkout protegido.
        </p>
        <form className="mp-search mp-rise mp-rise--delay-2" onSubmit={submit} role="search" aria-label="Buscar eventos">
          <label className="sr-only" htmlFor="mp-q">Buscar por nome, cidade, organizador</label>
          <input
            id="mp-q"
            name="q"
            type="search"
            inputMode="search"
            autoComplete="off"
            placeholder="Buscar eventos: corridas, shows, congressos…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <label className="sr-only" htmlFor="mp-city">Filtrar por cidade</label>
          <input
            id="mp-city"
            name="city"
            type="search"
            inputMode="text"
            autoComplete="off"
            placeholder="Cidade — ex.: Goiânia"
            value={city}
            onChange={(event) => setCity(event.target.value)}
            style={{ maxWidth: '190px' }}
          />
          <button type="submit">Explorar</button>
        </form>
        <div className="mp-hero-links">
          <Link className="mp-btn" href="/#catalogo">Explorar eventos</Link>
          <Link className="mp-btn mp-btn--outline" href="/#categorias">Ver categorias</Link>
        </div>
        <dl className="mp-stats" aria-label="Sinais da plataforma">
          <div className="mp-stat">
            <dt>Eventos em destaque</dt>
            <dd>{featuredCount > 0 ? featuredCount : '—'}</dd>
          </div>
          <div className="mp-stat">
            <dt>Próximos eventos</dt>
            <dd>{stats.upcoming > 0 ? stats.upcoming : '—'}</dd>
          </div>
          <div className="mp-stat">
            <dt>Modo atual</dt>
            <dd><small>Homologação · sem pagamentos reais</small></dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
