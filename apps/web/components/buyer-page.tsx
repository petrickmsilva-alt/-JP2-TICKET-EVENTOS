'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import type { SessionResponse } from '../lib/commerce';
import { buyerSession, logoutBuyer, readableError } from '../lib/commerce';
import { BuyerAuth } from './buyer-auth';

export function BuyerPage({ title, children }: {
  title: string;
  children: (session: SessionResponse, reloadKey: number) => ReactNode;
}) {
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    buyerSession().then((result) => {
      if (active && (!result.mfaRequired || result.user.mfaVerified)) setSession(result);
    }).catch(() => { /* The login form handles authentication errors. */ })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [reloadKey]);

  async function logout() {
    setBusy(true); setError(null);
    try { await logoutBuyer(); setSession(null); }
    catch (reason) { setError(readableError(reason)); }
    finally { setBusy(false); }
  }

  return <main className="container">
    <nav className="actions" aria-label="Navegação"><Link href="/">Início</Link><Link href="/pedidos">Meus pedidos</Link><Link href="/ingressos">Meus ingressos</Link></nav>
    <header className="hero"><p className="eyebrow">MASTERPLAY · ÁREA DO COMPRADOR</p><h1>{title}</h1></header>
    {error && <p className="alert" role="alert">{error}</p>}
    {checking ? <p className="card">Verificando sessão…</p> : session ? <>
      <section className="card"><div className="section-heading"><div><h2>{session.user.fullName}</h2><p>{session.user.email}</p></div><div className="actions">
        <button className="secondary" disabled={busy} onClick={() => setReloadKey((key) => key + 1)}>Recarregar</button>
        <button className="secondary" disabled={busy} onClick={logout}>Sair</button>
      </div></div></section>
      {children(session, reloadKey)}
    </> : <BuyerAuth busy={busy} setBusy={setBusy} onSession={(result) => { setSession(result); setError(null); }} />}
  </main>;
}
