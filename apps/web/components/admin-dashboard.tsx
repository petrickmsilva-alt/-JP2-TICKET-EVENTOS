'use client';

import { useEffect, useState, useCallback } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError, apiFetch } from '../lib/api';
import { money } from '../lib/commerce';

/**
 * Visão geral do negócio — todos os números vêm da API (/finance/summary,
 * /events e /orders), sempre com a permissão efetiva do operador. Nada
 * inventado: estados sem dado são sempre mostrados como vazios, nunca fingidos.
 * Cobertura: até 100 eventos e 100 pedidos no escopo do operador.
 */

interface FinanceSummary {
  grossCents: string;
  platformFeeCents: string;
  pspFeeCents: string;
  netRevenueCents: string;
  refundAdjustmentCents: string;
  entryCount: number;
  refunds: { requested: number; completed: number; rejected: number };
}

interface DashboardEventView {
  id: string;
  title: string;
  slug: string;
  status: string;
  startsAt: string;
  isFictitious?: boolean;
}

interface DashboardOrder {
  id: string;
  status: string;
  createdAt: string;
}

interface Props {
  session: SessionResponse;
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return `${error.problem.detail} [${error.problem.code}]`;
  return error instanceof Error ? error.message : 'Erro inesperado';
}

const STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Rascunho',
  PENDING_APPROVAL: 'Pendente de aprovação',
  APPROVED: 'Aprovado',
  PUBLISHED: 'Publicado',
  SUSPENDED: 'Suspenso',
  CANCELLED: 'Cancelado',
  FINISHED: 'Encerrado',
};

export function AdminDashboard({ session }: Props) {
  const canReadEvents = session.permissions.includes('events.read.internal');
  const canReadFinance = session.permissions.includes('finance.read.internal');
  const canReadOrders = session.permissions.includes('orders.read');

  const [finance, setFinance] = useState<FinanceSummary | null>(null);
  const [events, setEvents] = useState<DashboardEventView[]>([]);
  const [orders, setOrders] = useState<DashboardOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const settled = await Promise.allSettled([
      (async () => {
        if (!canReadEvents) return [] as DashboardEventView[];
        const result = await apiFetch<{ items: DashboardEventView[] }>('/events?limit=100');
        return result.items;
      })(),
      (async () => {
        if (!canReadFinance) return null as FinanceSummary | null;
        return apiFetch<FinanceSummary>('/finance/summary');
      })(),
      (async () => {
        if (!canReadOrders) return [] as DashboardOrder[];
        const result = await apiFetch<{ data: DashboardOrder[] }>('/orders?limit=100');
        return result.data;
      })(),
    ]);
    const [eventsResult, financeResult, ordersResult] = settled;

    if (eventsResult.status === 'fulfilled') setEvents(eventsResult.value);
    else setError((prev) => prev ?? errorMessage(eventsResult.reason));
    if (financeResult.status === 'fulfilled') setFinance(financeResult.value);
    else setError((prev) => prev ?? errorMessage(financeResult.reason));
    if (ordersResult.status === 'fulfilled') setOrders(ordersResult.value);
    else setError((prev) => prev ?? errorMessage(ordersResult.reason));

    setLoading(false);
  }, [canReadEvents, canReadFinance, canReadOrders]);

  useEffect(() => { void load(); }, [load]);

  const now = Date.now();
  const published = events.filter((e) => e.status === 'PUBLISHED');
  const upcoming = published
    .filter((e) => new Date(e.startsAt).getTime() >= now)
    .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())
    .slice(0, 5);
  const pendingOrders = orders.filter((o) => ['PENDING', 'REQUIRES_ACTION', 'PROCESSING'].includes(o.status));

  if (!canReadEvents && !canReadFinance && !canReadOrders) return null;

  return (
    <section className="mp-admin-section mp-dashboard" aria-labelledby="overview-title">
      <h2 id="overview-title">Visão geral do negócio</h2>
      <p className="muted">
        Números reais da API — nenhuma fonte inventada. Cobertura: até 100 registros no seu escopo.
        Estados sem dado são sempre exibidos como vazios, nunca fingidos.
      </p>
      {error && <p className="mp-alert" role="alert">{error}</p>}
      {loading ? (
        <p className="muted">Carregando visão geral…</p>
      ) : (
        <>
          <dl className="facts">
            <div><dt>Eventos no escopo</dt><dd>{events.length}</dd></div>
            <div><dt>Publicados</dt><dd>{published.length}</dd></div>
            <div><dt>Rascunhos</dt><dd>{events.filter((e) => e.status === 'DRAFT').length}</dd></div>
            <div><dt>Pendentes de aprovação</dt><dd>{events.filter((e) => e.status === 'PENDING_APPROVAL').length}</dd></div>
            <div><dt>Pedidos (amostra)</dt><dd>{orders.length}</dd></div>
            <div><dt>Pedidos pendentes</dt><dd>{pendingOrders.length}</dd></div>
            {canReadFinance && finance && (
              <>
                <div><dt>Faturamento bruto</dt><dd>{money(Number(finance.grossCents))}</dd></div>
                <div><dt>Receita líquida</dt><dd>{money(Number(finance.netRevenueCents))}</dd></div>
                <div><dt>Taxa plataforma</dt><dd>{money(Number(finance.platformFeeCents))}</dd></div>
                <div><dt>Taxa PSP</dt><dd>{money(Number(finance.pspFeeCents))}</dd></div>
                <div><dt>Ajustes de reembolso</dt><dd>{money(Number(finance.refundAdjustmentCents))}</dd></div>
                <div><dt>Reembolsos solicitados</dt><dd>{finance.refunds.requested}</dd></div>
                <div><dt>Reembolsos concluídos</dt><dd>{finance.refunds.completed}</dd></div>
              </>
            )}
          </dl>

          {upcoming.length > 0 ? (
            <>
              <h3>Próximos eventos publicados</h3>
              <ul className="audit-list">
                {upcoming.map((event) => (
                  <li key={event.id}>
                    <strong>{event.title}</strong>
                    <span>{new Date(event.startsAt).toLocaleString('pt-BR')}</span>
                    <small>{event.slug}</small>
                  </li>
                ))}
              </ul>
            </>
          ) : canReadEvents ? (
            <p className="muted">Nenhum evento publicado com data futura. Publicações aprovadas vão aparecer aqui.</p>
          ) : null}
        </>
      )}
    </section>
  );
}

export function eventStatusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}
