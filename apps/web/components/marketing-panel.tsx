'use client';

import { useEffect, useState } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError } from '../lib/api';
import { money } from '../lib/commerce';
import { listCampaigns, eventMarketingStats, type MarketingCampaignSummary, type EventMarketingStats } from '../lib/marketing';
import { FeaturedPanel } from './featured-panel';

interface EventRef {
  id: string;
  title: string;
  slug: string;
  status: string;
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return `${error.problem.detail} [${error.problem.code}]`;
  return error instanceof Error ? error.message : 'Erro inesperado.';
}

function CampaignTable({ rows, empty }: { rows: MarketingCampaignSummary[]; empty: string }) {
  if (!rows.length) return <p className="muted">{empty}</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Campanha</th><th>Visitas</th><th>Pedidos pagos</th><th>Receita</th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.campaignCode}>
              <td>{row.campaignCode}</td>
              <td>{row.visits.toLocaleString('pt-BR')}</td>
              <td>{row.ordersPaid.toLocaleString('pt-BR')}</td>
              <td>{money(row.revenueCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Admin campaigns and per-event marketing indicators (Fluxo D + Fluxo E). */
export function MarketingPanel({ session, events }: { session: SessionResponse; events: EventRef[] }) {
  const [campaigns, setCampaigns] = useState<MarketingCampaignSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [stats, setStats] = useState<EventMarketingStats | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!session.permissions.includes('marketing.campaigns.read')) return undefined;
    let active = true;
    setError(null);
    listCampaigns()
      .then((result) => { if (active) setCampaigns(result.campaigns); })
      .catch((reason) => { if (active) setError(errorMessage(reason)); });
    return () => { active = false; };
  }, [session]);

  async function loadStats(eventId: string) {
    setBusy(true); setError(null); setSelectedId(eventId); setStats(null);
    try { setStats(await eventMarketingStats(eventId)); }
    catch (reason) { setError(errorMessage(reason)); setSelectedId(null); }
    finally { setBusy(false); }
  }

  if (!session.permissions.includes('marketing.campaigns.read')) return null;

  return (
    <>
      <section className="mp-admin-section" aria-labelledby="campaigns-title">
        <h2 id="campaigns-title">Campanhas e atribuição</h2>
        <p className="muted">Visitas, pedidos pagos e receita por campanha (top 25, escopo do organizador).</p>
        {error && <p className="mp-alert" role="alert">{error}</p>}
        {campaigns === null
          ? <p className="muted">Carregando campanhas…</p>
          : <CampaignTable rows={campaigns} empty="Nenhuma campanha com visitas ou pedidos pagos ainda." />}
      </section>

      <FeaturedPanel session={session} events={events} />

      <section className="mp-admin-section" aria-labelledby="event-stats-title">
        <h2 id="event-stats-title">Indicadores por evento</h2>
        {events.length === 0
          ? <p className="muted">Nenhum evento no escopo.</p>
          : <div className="actions">{events.slice(0, 12).map((event) => (
            <button
              key={event.id}
              type="button"
              className={selectedId === event.id ? undefined : 'secondary'}
              disabled={busy}
              onClick={() => void loadStats(event.id)}
            >
              {event.title}
            </button>
          ))}</div>}
        {busy && <p className="muted">Carregando estatísticas…</p>}
        {stats && (
          <>
            <dl className="facts">
              <div><dt>Visitas</dt><dd>{stats.views.toLocaleString('pt-BR')}</dd></div>
              <div><dt>Pedidos pagos</dt><dd>{stats.ordersPaid.toLocaleString('pt-BR')}</dd></div>
              <div><dt>Pendentes</dt><dd>{stats.ordersPending.toLocaleString('pt-BR')}</dd></div>
              <div><dt>Receita</dt><dd>{money(stats.revenueCents)}</dd></div>
              <div><dt>Ingressos emitidos</dt><dd>{stats.ticketsIssued.toLocaleString('pt-BR')}</dd></div>
              <div><dt>Cupons usados</dt><dd>{stats.couponsUsed.toLocaleString('pt-BR')}</dd></div>
            </dl>
            <h3>Campanhas do evento</h3>
            <CampaignTable rows={stats.campaigns} empty="Nenhuma atribuição para este evento." />
          </>
        )}
      </section>
    </>
  );
}
