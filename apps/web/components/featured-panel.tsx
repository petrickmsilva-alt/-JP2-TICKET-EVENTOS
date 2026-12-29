'use client';

import { useCallback, useEffect, useState } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { adminErrorMessage } from '../lib/admin-errors';
import { listFeatured, setFeatured, type FeaturedEvent } from '../lib/featured';

interface FeaturedPanelProps {
  session: SessionResponse;
  events: { id: string; title: string; slug: string; status: string }[];
}


/** Admin vitrine: featured/vitrine management (Fluxo I, Frente 10). */
export function FeaturedPanel({ session, events }: FeaturedPanelProps) {
  const [items, setItems] = useState<FeaturedEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const permitted = session.permissions.includes('marketing.campaigns.manage');

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const result = await listFeatured();
      setItems(result.items);
    } catch (reason) {
      setError(adminErrorMessage(reason));
      setItems([]);
    }
  }, []);

  useEffect(() => {
    if (!permitted) return undefined;
    void refresh();
    return () => undefined;
  }, [permitted, refresh]);

  if (!permitted) return null;

  async function toggle(event: { id: string; title: string; isFeatured: boolean }) {
    setBusyId(event.id); setError(null);
    try {
      await setFeatured(event.id, { enabled: !event.isFeatured, order: 0 });
      await refresh();
    } catch (reason) {
      setError(adminErrorMessage(reason));
    } finally { setBusyId(null); }
  }

  const featuredIds = new Set((items ?? []).map((item) => item.id));
  const publishedEvents = events.filter((event) => event.status === 'PUBLISHED');

  return <section className="mp-admin-section" aria-labelledby="featured-panel-title">
    <h2 id="featured-panel-title">Destaques da vitrine</h2>
    <p className="muted">Eventos em evidência: dê destaque ou remova da vitrine. Somente eventos publicados.</p>
    {error && <p className="mp-alert" role="alert">{error}</p>}
    {items === null ? <p className="muted">Carregando destaques…</p> : <>
      <h3>Em evidência</h3>
      {items.length === 0 ? <p className="muted">Nenhum evento em destaque.</p> : <ul>
        {items.map((item) => <li key={item.id}><strong>{item.title}</strong> <span className="muted">({item.category?.name})</span></li>)}
      </ul>}
      <h3>Eventos publicados</h3>
      {publishedEvents.length === 0 ? <p className="muted">Nenhum evento publicado no escopo.</p> : <div className="actions">
        {publishedEvents.map((event) => {
          const isFeatured = featuredIds.has(event.id);
          return <button key={event.id} type="button" className={isFeatured ? 'secondary' : undefined} disabled={busyId === event.id} onClick={() => void toggle({ id: event.id, title: event.title, isFeatured })}>
            {busyId === event.id ? 'Salvando…' : isFeatured ? `Remover destaque: ${event.title}` : `Destacar: ${event.title}`}
          </button>;
        })}
      </div>}
    </>}
  </section>;
}
