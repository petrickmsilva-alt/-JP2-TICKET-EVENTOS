'use client';

import { useEffect, useState } from 'react';
import { addFavorite, removeFavorite, fetchFavorites } from '../lib/marketplace';
import { ApiError } from '../lib/api';
import { buyerSession } from '../lib/commerce';

/** Favorite toggle for a public event. Requires a buyer session; guests see a sign-in hint. */
export function FavoriteButton({ eventId }: { eventId: string }) {
  const [session, setSession] = useState<{ user: { email: string } } | null | undefined>(undefined);
  const [favorite, setFavorite] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    buyerSession()
      .then((result) => {
        if (active) setSession(result);
      })
      .catch(() => { if (active) setSession(null); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (session === undefined || session === null) return;
    let active = true;
    fetchFavorites()
      .then((result) => {
        if (!active) return;
        setFavorite(result.items.some((item) => item.id === eventId));
      })
      .catch(() => { if (active) setFavorite(false); });
    return () => { active = false; };
  }, [session, eventId]);

  if (session === undefined) return <p className="muted">Verificando sessão…</p>;
  if (session === null) return <section className="mp-info-panel"><p className="muted">Entre com sua conta para salvar eventos em favoritos.</p></section>;

  async function toggle() {
    setBusy(true); setError(null);
    try {
      if (favorite) { await removeFavorite(eventId); setFavorite(false); }
      else { await addFavorite(eventId); setFavorite(true); }
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.problem.detail : 'Não foi possível atualizar favoritos.');
    } finally { setBusy(false); }
  }

  return <section className="mp-info-panel" aria-labelledby="favorite-title">
    <h2 id="favorite-title">Favoritos</h2>
    <p className="muted">Salve eventos para acompanhar novidades e preparar compras.</p>
    <button type="button" className={favorite ? 'secondary' : undefined} disabled={busy} onClick={() => void toggle()}>
      {busy ? 'Salvando…' : favorite ? 'Remover dos favoritos' : 'Salvar nos favoritos'}
    </button>
    {error && <p className="mp-alert" role="alert">{error}</p>}
  </section>;
}
