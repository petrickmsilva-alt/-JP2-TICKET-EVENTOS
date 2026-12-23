'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { fetchFavorites, removeFavorite, type FavoriteItem } from '../lib/marketplace';
import { buyerSession } from '../lib/commerce';
import { ApiError } from '../lib/api';

function eventDate(iso: string | null): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', { dateStyle: 'full', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
  } catch { return ''; }
}

export function FavoritesList() {
  const [session, setSession] = useState<{ user: { email: string } } | null | undefined>(undefined);
  const [items, setItems] = useState<FavoriteItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    buyerSession()
      .then((result) => { if (active) setSession(result); })
      .catch(() => { if (active) setSession(null); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!session) return;
    let active = true;
    setLoading(true);
    fetchFavorites()
      .then((result) => { if (active) setItems(result.items); })
      .catch((reason) => { if (active) setError(reason instanceof ApiError ? reason.problem.detail : 'Não foi possível carregar favoritos.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [session]);

  async function remove(eventId: string) {
    setBusyId(eventId); setError(null);
    try {
      await removeFavorite(eventId);
      setItems((current) => current.filter((item) => item.id !== eventId));
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.problem.detail : 'Não foi possível remover favorito.');
    } finally { setBusyId(null); }
  }

  if (session === undefined) return <p className="card">Verificando sessão…</p>;
  if (session === null) return <section className="card"><h2>Entre para ver favoritos</h2><p className="muted">Faça login para salvar eventos em sua lista pessoal.</p></section>;

  return <>
    {error && <p className="alert" role="alert">{error}</p>}
    {loading ? <p className="card">Carregando favoritos…</p> : items.length === 0 ? <section className="card"><h2>Nenhum favorito</h2><p className="muted">Salve eventos para acompanhar as próximas etapas.</p></section> : <div className="catalog-grid">
      {items.map((event) => <article className="event-card" key={event.id}>
        <p className="eyebrow">{event.isFictitious ? 'HOMOLOGAÇÃO · ' : ''}{event.category?.name ?? 'Evento'}</p>
        <h2><Link href={`/eventos/${event.slug}`}>{event.title}</Link></h2>
        <p>{eventDate(event.startsAt)}</p>
        <p className="muted">{event.venue ? `${event.venue.name} · ${event.venue.city}/${event.venue.state}` : ''}</p>
        <button type="button" className="secondary" disabled={busyId === event.id} onClick={() => void remove(event.id)}>{busyId === event.id ? 'Removendo…' : 'Remover favorito'}</button>
      </article>)}
    </div>}
  </>;
}
