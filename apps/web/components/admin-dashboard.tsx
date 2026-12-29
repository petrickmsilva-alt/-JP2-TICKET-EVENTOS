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
 *
 * Honestidade dos dados:
 * - Cada fonte tem estado próprio (skipped / loading / ready / error).
 * - Uma fonte que falha mostra indisponibilidade — nunca aparece como "zero registros".
 * - Dados carregados anteriormente são preservados enquanto o retry não resolve.
 * - Estados vazios (lista vazia verificada) só aparecem com dados verificados.
 * Cobertura real: até 50 pedidos e 100 eventos e 50 organizadores por escopo.
 */

export const ORDERS_LIMIT = 50;
const EVENTS_LIMIT = 100;
const ORGANIZERS_LIMIT = 50;

/* ---------------- Contracts ---------------- */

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

/* ---------------- Supported states ---------------- */

/** Estados de pedido que significam "fila de atenção de pagamento" (a API é autoridade). */
export const PENDING_ORDER_STATUSES = ['PENDING_PAYMENT', 'PAYMENT_REVIEW'] as const;

export const ORDER_STATUS_LABEL: Record<string, string> = {
  PENDING_PAYMENT: 'Aguardando pagamento',
  PAYMENT_REVIEW: 'Em revisão de pagamento',
  PAID: 'Pago',
  CANCELLED: 'Cancelado',
  EXPIRED: 'Expirado',
};

/** Rascunho vs aguardando validação — indicadores separados para não distorcer a operação. */
export const ORGANIZER_DRAFT_STATUS = 'DRAFT';
export const ORGANIZER_PENDING_VALIDATION_STATUS = 'PENDING_VALIDATION';

export const ORGANIZER_STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Rascunho',
  PENDING_VALIDATION: 'Aguardando validação',
  APPROVED: 'Aprovado',
  REJECTED: 'Rejeitado',
  SUSPENDED: 'Suspenso',
};

export const EVENT_STATUS_LABEL: Record<string, string> = {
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

/* ---------------- Availability machine ---------------- */

type SourceKey = 'events' | 'orders' | 'finance' | 'organizers';

type SourceStatus = 'skipped' | 'loading' | 'ready' | 'error';

interface SourceState<T> {
  status: SourceStatus;
  data: T | null;
  error: string | null;
}

interface DashboardStates {
  events: SourceState<DashboardEventView[]>;
  orders: SourceState<DashboardOrder[]>;
  finance: SourceState<FinanceSummary>;
  organizers: SourceState<DashboardOrganizer[]>;
}

const SOURCE_LABEL: Record<SourceKey, string> = {
  events: 'Eventos',
  orders: 'Pedidos',
  finance: 'Financeiro',
  organizers: 'Organizadores',
};

const SOURCE_ERROR_FALLBACK: Record<SourceKey, string> = {
  events: 'Não foi possível carregar os eventos.',
  orders: 'Não foi possível carregar os pedidos.',
  finance: 'Não foi possível carregar os indicadores financeiros.',
  organizers: 'Não foi possível carregar os organizadores.',
};

function initialStates(permissions: string[]): DashboardStates {
  const skipped = { status: 'skipped' as const, data: null, error: null };
  const loading = { status: 'loading' as const, data: null, error: null };
  return {
    events: permissions.includes('events.read.internal') ? { ...loading } : skipped,
    orders: permissions.includes('orders.read') ? { ...loading } : skipped,
    finance: permissions.includes('finance.read.internal') ? { ...loading } : skipped,
    organizers: permissions.includes('organizers.read') ? { ...loading } : skipped,
  };
}

export interface AdminDashboardProps {
  session: SessionResponse;
}

export function AdminDashboard({ session }: AdminDashboardProps) {
  const permissions = session.permissions;
  const canReadEvents = permissions.includes('events.read.internal');
  const canReadFinance = permissions.includes('finance.read.internal');
  const canReadOrders = permissions.includes('orders.read');
  const canReadOrganizers = permissions.includes('organizers.read');

  const [states, setStates] = useState<DashboardStates>(() => initialStates(permissions));

  const fetchKey = useCallback(async (key: SourceKey) => {
    // Skip when the operator has no read permission for this source.
    if (key === 'events' && !canReadEvents) return;
    if (key === 'orders' && !canReadOrders) return;
    if (key === 'finance' && !canReadFinance) return;
    if (key === 'organizers' && !canReadOrganizers) return;

    // Loading state keeps previously loaded data — nothing is erased on retry.
    setStates((prev) => ({ ...prev, [key]: { ...prev[key], status: 'loading', error: null } }));

    try {
      if (key === 'events') {
        const result = await apiFetch<{ items: DashboardEventView[] }>(`/events?limit=${EVENTS_LIMIT}`);
        setStates((prev) => ({ ...prev, events: { status: 'ready', data: Array.isArray(result?.items) ? result.items : [], error: null } }));
        return;
      }
      if (key === 'orders') {
        const result = await apiFetch<{ data: DashboardOrder[] }>(`/orders?limit=${ORDERS_LIMIT}`);
        setStates((prev) => ({ ...prev, orders: { status: 'ready', data: Array.isArray(result?.data) ? result.data : [], error: null } }));
        return;
      }
      if (key === 'finance') {
        const result = await apiFetch<FinanceSummary>('/finance/summary');
        setStates((prev) => ({ ...prev, finance: { status: 'ready', data: result ?? null, error: null } }));
        return;
      }
      const result = await apiFetch<{ items: DashboardOrganizer[] }>(`/organizers?limit=${ORGANIZERS_LIMIT}`);
      setStates((prev) => ({ ...prev, organizers: { status: 'ready', data: Array.isArray(result?.items) ? result.items : [], error: null } }));
    } catch (reason: unknown) {
      setStates((prev) => ({
        ...prev,
        [key]: { ...prev[key], status: 'error' as const, error: adminErrorMessage(reason, SOURCE_ERROR_FALLBACK[key]) },
      }));
    }
  }, [canReadEvents, canReadOrders, canReadFinance, canReadOrganizers]);

  useEffect(() => {
    void Promise.all([fetchKey('events'), fetchKey('orders'), fetchKey('finance'), fetchKey('organizers')]);
  }, [fetchKey]);

  // A retry re-fetches ONLY the sources that failed — ready data is preserved untouched.
  const retryFailed = useCallback(() => {
    const failed = (Object.keys(states) as SourceKey[]).filter((key) => states[key].status === 'error');
    void Promise.all(failed.map((key) => fetchKey(key)));
  }, [states, fetchKey]);

  const retrySource = useCallback((key: SourceKey) => {
    void fetchKey(key);
  }, [fetchKey]);

  /* ---- derived data — only from verified sources ---- */

  const eventsData = states.events.data ?? [];
  const ordersData = states.orders.data ?? [];
  const financeData = states.finance.data ?? null;
  const organizersData = states.organizers.data ?? [];

  const now = Date.now();
  const published = eventsData.filter((e) => e.status === 'PUBLISHED');
  const upcoming = published
    .filter((e) => new Date(e.startsAt).getTime() >= now)
    .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())
    .slice(0, 5);
  const pendingApprovalEvents = eventsData.filter((e) => e.status === 'PENDING_APPROVAL');
  const pendingOrders = ordersData.filter((o) => (PENDING_ORDER_STATUSES as readonly string[]).includes(o.status));
  const draftOrganizers = organizersData.filter((o) => o.status === ORGANIZER_DRAFT_STATUS);
  const pendingValidationOrganizers = organizersData.filter((o) => o.status === ORGANIZER_PENDING_VALIDATION_STATUS);

  const anySourceReachable = canReadEvents || canReadFinance || canReadOrders || canReadOrganizers;

  if (!anySourceReachable) return null;

  /* ---- presentation ---- */

  const failedKeys = (Object.keys(states) as SourceKey[]).filter((key) => states[key].status === 'error');
  const failedLabels = failedKeys.map((key) => SOURCE_LABEL[key]);
  const allSettled = Object.values(states).every((s) => s.status === 'ready' || s.status === 'error' || s.status === 'skipped');

  return (
    <section className="mp-admin-section mp-dashboard" aria-labelledby="overview-title">
      <SectionHead
        eyebrow="Operação"
        title="Visão geral do negócio"
        headingId="overview-title"
        description="Números reais da API, dentro do escopo do operador. Amostra: até 100 eventos, 50 pedidos e 50 organizadores por escopo. Fonte indisponível mostra indisponibilidade — nunca zero fingido."
      />

      {failedKeys.length > 0 && (
        <ErrorAlert
          message={`Indicadores indisponíveis: ${failedLabels.join(', ')}. Tente novamente — os dados carregados anteriormente continuam exibidos.`}
          onRetry={retryFailed}
        />
      )}

      {!allSettled ? (
        <LoadingState label="Carregando visão geral…" />
      ) : (
        <>
          <div className="mp-kpi-grid">
            {canReadEvents && states.events.data !== null && (
              <>
                <KpiCard label="Eventos no escopo" value={eventsData.length.toLocaleString('pt-BR')} sub={`${published.length} publicado(s)`} />
                <KpiCard label="Publicados" value={published.length.toLocaleString('pt-BR')} tone="success" />
                <KpiCard
                  label="Pendentes de aprovação"
                  value={pendingApprovalEvents.length.toLocaleString('pt-BR')}
                  tone={pendingApprovalEvents.length ? 'warning' : 'neutral'}
                  sub={pendingApprovalEvents.length ? 'Aguardando revisão técnica' : 'Nenhum pendente'}
                />
              </>
            )}
            {canReadOrders && states.orders.data !== null && (
              <>
                <KpiCard label="Pedidos (amostra)" value={ordersData.length.toLocaleString('pt-BR')} sub={`${pendingOrders.length} na fila`} />
                <KpiCard
                  label="Pedidos pendentes"
                  value={pendingOrders.length.toLocaleString('pt-BR')}
                  tone={pendingOrders.length ? 'warning' : 'neutral'}
                  sub="Aguardando pagamento ou revisão de pagamento"
                />
              </>
            )}
            {canReadOrganizers && states.organizers.data !== null && (
              <>
                <KpiCard label="Rascunhos" value={draftOrganizers.length.toLocaleString('pt-BR')} sub="Organizadores em rascunho" />
                <KpiCard
                  label="Aguardando validação"
                  value={pendingValidationOrganizers.length.toLocaleString('pt-BR')}
                  tone={pendingValidationOrganizers.length ? 'warning' : 'neutral'}
                  sub="Organizadores aguardando validação"
                />
              </>
            )}
            {canReadFinance && financeData ? (
              <>
                <KpiCard label="Faturamento bruto" value={money(Number(financeData.grossCents))} tone="accent" />
                <KpiCard label="Receita líquida" value={money(Number(financeData.netRevenueCents))} tone="success" />
                <KpiCard label="Taxa plataforma" value={money(Number(financeData.platformFeeCents))} sub={`PSP ${money(Number(financeData.pspFeeCents))}`} />
                <KpiCard label="Ajuste de reembolsos" value={money(Number(financeData.refundAdjustmentCents))} sub="Ajuste monetário de reembolsos" />
                <KpiCard label="Reembolsos solicitados" value={financeData.refunds.requested.toLocaleString('pt-BR')} sub="Total solicitado" />
                <KpiCard label="Reembolsos concluídos" value={financeData.refunds.completed.toLocaleString('pt-BR')} tone="success" sub="Total concluído" />
                <KpiCard
                  label="Reembolsos recusados"
                  value={financeData.refunds.rejected.toLocaleString('pt-BR')}
                  tone={financeData.refunds.rejected ? 'danger' : 'neutral'}
                  sub="Total recusado"
                />
              </>
            ) : null}
          </div>

          {/* Per-source unavailability blocks — only when the source failed with no data */}
          {states.events.status === 'error' && !states.events.data && (
            <div className="mp-unavailable" role="alert" aria-label="Eventos indisponíveis">
              <div className="mp-unavailable-body">
                <p className="mp-unavailable-title">Eventos indisponíveis</p>
                <p className="mp-unavailable-detail">{states.events.error}</p>
              </div>
              <button type="button" className="mp-alert-retry" onClick={() => retrySource('events')}>Tentar novamente</button>
            </div>
          )}
          {states.orders.status === 'error' && !states.orders.data && (
            <div className="mp-unavailable" role="alert" aria-label="Pedidos indisponíveis">
              <div className="mp-unavailable-body">
                <p className="mp-unavailable-title">Pedidos indisponíveis</p>
                <p className="mp-unavailable-detail">{states.orders.error}</p>
              </div>
              <button type="button" className="mp-alert-retry" onClick={() => retrySource('orders')}>Tentar novamente</button>
            </div>
          )}
          {states.finance.status === 'error' && !states.finance.data && (
            <div className="mp-unavailable" role="alert" aria-label="Financeiro indisponível">
              <div className="mp-unavailable-body">
                <p className="mp-unavailable-title">Indicadores financeiros indisponíveis</p>
                <p className="mp-unavailable-detail">{states.finance.error}</p>
              </div>
              <button type="button" className="mp-alert-retry" onClick={() => retrySource('finance')}>Tentar novamente</button>
            </div>
          )}
          {states.organizers.status === 'error' && !states.organizers.data && (
            <div className="mp-unavailable" role="alert" aria-label="Organizadores indisponíveis">
              <div className="mp-unavailable-body">
                <p className="mp-unavailable-title">Organizadores indisponíveis</p>
                <p className="mp-unavailable-detail">{states.organizers.error}</p>
              </div>
              <button type="button" className="mp-alert-retry" onClick={() => retrySource('organizers')}>Tentar novamente</button>
            </div>
          )}

          <div className="mp-attention">
            {canReadEvents && states.events.data !== null && (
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

            {canReadOrders && states.orders.data !== null && (
              <section className="mp-attention-block" aria-labelledby="pending-orders-title">
                <h3 id="pending-orders-title">Pedidos que exigem atenção</h3>
                {pendingOrders.length === 0 ? (
                  <EmptyState
                    title="Nenhum pedido na fila"
                    description="Pedidos aguardando pagamento ou em revisão de pagamento aparecem aqui."
                  />
                ) : (
                  <ul className="mp-list">
                    {pendingOrders.slice(0, 8).map((order) => (
                      <li key={order.id} className="mp-list-row">
                        <div className="mp-list-main">
                          <strong>Pedido {order.id.slice(0, 8)}</strong>
                          <span className="muted">Criado em {new Date(order.createdAt).toLocaleString('pt-BR')}</span>
                        </div>
                        <StatusPill status={order.status} labels={ORDER_STATUS_LABEL} />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {canReadOrganizers && states.organizers.data !== null && (
              <section className="mp-attention-block" aria-labelledby="organizers-attention-title">
                <h3 id="organizers-attention-title">Organizadores precisando de ação</h3>
                {draftOrganizers.length === 0 && pendingValidationOrganizers.length === 0 ? (
                  <EmptyState
                    title="Nenhum organizador pendente"
                    description="Rascunhos e organizadores aguardando validação aparecem aqui — separados."
                  />
                ) : (
                  <>
                    {draftOrganizers.length > 0 && (
                      <div className="mp-organizer-group">
                        <p className="mp-organizer-group-label">Rascunhos ({draftOrganizers.length})</p>
                        <ul className="mp-list">
                          {draftOrganizers.slice(0, 5).map((organizer) => (
                            <li key={organizer.id} className="mp-list-row">
                              <div className="mp-list-main">
                                <strong>{organizer.tradeName ?? organizer.legalName}</strong>
                                <span className="muted">versão {organizer.version}</span>
                              </div>
                              <StatusPill status={organizer.status} labels={{ DRAFT: 'Rascunho' }} />
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {pendingValidationOrganizers.length > 0 && (
                      <div className="mp-organizer-group">
                        <p className="mp-organizer-group-label">Aguardando validação ({pendingValidationOrganizers.length})</p>
                        <ul className="mp-list">
                          {pendingValidationOrganizers.slice(0, 5).map((organizer) => (
                            <li key={organizer.id} className="mp-list-row">
                              <div className="mp-list-main">
                                <strong>{organizer.tradeName ?? organizer.legalName}</strong>
                                <span className="muted">versão {organizer.version}</span>
                              </div>
                              <StatusPill status={organizer.status} labels={{ PENDING_VALIDATION: 'Aguardando validação' }} />
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                )}
              </section>
            )}
          </div>
        </>
      )}
    </section>
  );
}
