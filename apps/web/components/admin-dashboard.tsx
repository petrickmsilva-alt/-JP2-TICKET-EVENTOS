'use client';

import { useCallback, useEffect, useState } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { apiFetch } from '../lib/api';
import { money } from '../lib/commerce';
import { adminErrorMessage } from '../lib/admin-errors';
import { EmptyState, ErrorAlert, KpiCard, LoadingState, SectionHead, StatusPill } from './admin-ui';

/**
 * Visão geral do negócio — todos os números vêm da API (/finance/summary, /events,
 * /orders, /organizers), sempre dentro do escopo e das permissões efetivas do operador.
 * Nada é inventado: estados sem dado aparecem como vazios, nunca fingidos.
 * Cobertura real: até 50 pedidos e 100 eventos e 50 organizadores por escopo.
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

interface DashboardOrganizer {
  id: string;
  legalName: string;
  tradeName: string | null;
  status: string;
  version: number;
}

interface Props {
  session: SessionResponse;
  organizers?: DashboardOrganizer[];
}

/**
 * The /orders list contract caps `limit` at 50 (see packages/contracts orderListQuerySchema
 * and docs/api/API_SPEC.yaml). The dashboard requests exactly that limit — anything higher
 * fails server-side validation (VALIDATION_ERROR) instead of returning more data.
 */
export const ORDERS_LIMIT = 50;

const EVENT_STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Rascunho',
  PENDING_APPROVAL: 'Pendente de aprovação',
  APPROVED: 'Aprovado',
  PUBLISHED: 'Publicado',
  SUSPENDED: 'Suspenso',
  CANCELLED: 'Cancelado',
  FINISHED: 'Encerrado',
};

export function eventStatusLabel(status: string): string {
  return EVENT_STATUS_LABEL[status] ?? status;
}

export function AdminDashboard({ session, organizers = [] }: Props) {
  const canReadEvents = session.permissions.includes('events.read.internal');
  const canReadFinance = session.permissions.includes('finance.read.internal');
  const canReadOrders = session.permissions.includes('orders.read');
  const canReadOrganizers = session.permissions.includes('organizers.read');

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
        const result = await apiFetch<{ data: DashboardOrder[] }>(`/orders?limit=${ORDERS_LIMIT}`);
        return result.data;
      })(),
    ]);
    const [eventsResult, financeResult, ordersResult] = settled;

    if (eventsResult.status === 'fulfilled') setEvents(eventsResult.value);
    else setError((prev) => prev ?? adminErrorMessage(eventsResult.reason, 'Não foi possível carregar os eventos.'));
    if (financeResult.status === 'fulfilled') setFinance(financeResult.value);
    else if (canReadFinance) setError((prev) => prev ?? adminErrorMessage(financeResult.reason, 'Não foi possível carregar os indicadores financeiros.'));
    if (ordersResult.status === 'fulfilled') setOrders(ordersResult.value);
    else if (canReadOrders) setError((prev) => prev ?? adminErrorMessage(ordersResult.reason, 'Não foi possível carregar as pedidos.'));

    setLoading(false);
  }, [canReadEvents, canReadFinance, canReadOrders]);

  useEffect(() => { void load(); }, [load]);

  const now = Date.now();
  const published = events.filter((e) => e.status === 'PUBLISHED');
  const upcoming = published
    .filter((e) => new Date(e.startsAt).getTime() >= now)
    .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())
    .slice(0, 5);
  const pendingApprovalEvents = events.filter((e) => e.status === 'PENDING_APPROVAL');
  const pendingOrders = orders.filter((o) => ['PENDING', 'REQUIRES_ACTION', 'PROCESSING'].includes(o.status));
  const pendingOrganizers = organizers.filter((o) => ['DRAFT', 'PENDING_VALIDATION'].includes(o.status));

  if (!canReadEvents && !canReadFinance && !canReadOrders && !canReadOrganizers) return null;

  return (
    <section className="mp-admin-section mp-dashboard" aria-labelledby="overview-title">
      <SectionHead
        eyebrow="Operação"
        title="Visão geral do negócio"
        headingId="overview-title"
        description={`Números reais da API, dentro do escopo do operador. Amostra: até 100 eventos, 50 pedidos e 50 organizadores por escopo. Estados sem dado aparecem como vazios, nunca fingidos.`}
      />

      {error ? <ErrorAlert message={error} onRetry={() => void load()} /> : null}

      {loading ? (
        <LoadingState label="Carregando visão geral…" />
      ) : (
        <>
          <div className="mp-kpi-grid">
            {canReadEvents ? (
              <>
                <KpiCard label="Eventos no escopo" value={events.length.toLocaleString('pt-BR')} sub={`${published.length} publicado(s)`} />
                <KpiCard label="Publicados" value={published.length.toLocaleString('pt-BR')} tone="success" />
                <KpiCard
                  label="Pendentes de aprovação"
                  value={pendingApprovalEvents.length.toLocaleString('pt-BR')}
                  tone={pendingApprovalEvents.length ? 'warning' : 'neutral'}
                  sub={pendingApprovalEvents.length ? 'Aguardando revisão técnica' : 'Nenhum pendente'}
                />
              </>
            ) : null}
            {canReadOrders ? (
              <>
                <KpiCard label="Pedidos (amostra)" value={orders.length.toLocaleString('pt-BR')} sub={`${pendingOrders.length} pendente(s)`} />
                <KpiCard label="Pedidos pendentes" value={pendingOrders.length.toLocaleString('pt-BR')} tone={pendingOrders.length ? 'warning' : 'neutral'} />
              </>
            ) : null}
            {canReadOrganizers ? (
              <KpiCard
                label="Organizadores pendentes"
                value={pendingOrganizers.length.toLocaleString('pt-BR')}
                tone={pendingOrganizers.length ? 'warning' : 'neutral'}
                sub={pendingOrganizers.length ? 'Aguardando validação' : 'Nenhum pendente'}
              />
            ) : null}
            {canReadFinance && finance ? (
              <>
                <KpiCard label="Faturamento bruto" value={money(Number(finance.grossCents))} tone="accent" />
                <KpiCard label="Receita líquida" value={money(Number(finance.netRevenueCents))} tone="success" />
                <KpiCard label="Taxa plataforma" value={money(Number(finance.platformFeeCents))} sub={`PSP ${money(Number(finance.pspFeeCents))}`} />
                <KpiCard
                  label="Reembolsos"
                  value={`${finance.refunds.completed}/${finance.refunds.requested}`}
                  tone={finance.refunds.requested > 0 ? 'warning' : 'neutral'}
                  sub={`Solicitados ${finance.refunds.requested} · concluídos ${finance.refunds.completed} · recusados ${finance.refunds.rejected}`}
                />
              </>
            ) : null}
          </div>

          <div className="mp-attention">
            {canReadEvents && (
              <section className="mp-attention-block" aria-labelledby="upcoming-title">
                <h3 id="upcoming-title">Próximos eventos publicados</h3>
                {upcoming.length === 0 ? (
                  <EmptyState
                    title="Nenhum evento publicado com data futura"
                    description="Publicações aprovadas e com data futura aparecem aqui — nenhum número é inventado."
                  />
                ) : (
                  <ul className="mp-list">
                    {upcoming.map((event) => (
                      <li key={event.id} className="mp-list-row">
                        <div className="mp-list-main">
                          <strong>{event.title}</strong>
                          <span className="muted">{new Date(event.startsAt).toLocaleString('pt-BR')}</span>
                        </div>
                        <StatusPill status={event.status} labels={{ PUBLISHED: 'Publicado' }} />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {canReadOrders && (
              <section className="mp-attention-block" aria-labelledby="pending-orders-title">
                <h3 id="pending-orders-title">Pedidos que exigem atenção</h3>
                {pendingOrders.length === 0 ? (
                  <EmptyState
                    title="Nenhum pedido na fila"
                    description="Pedidos pendentes, com ação requerida ou em processamento aparecem aqui."
                  />
                ) : (
                  <ul className="mp-list">
                    {pendingOrders.slice(0, 8).map((order) => (
                      <li key={order.id} className="mp-list-row">
                        <div className="mp-list-main">
                          <strong>Pedido {order.id.slice(0, 8)}</strong>
                          <span className="muted">Criado em {new Date(order.createdAt).toLocaleString('pt-BR')}</span>
                        </div>
                        <StatusPill status={order.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
        </>
      )}
    </section>
  );
}
