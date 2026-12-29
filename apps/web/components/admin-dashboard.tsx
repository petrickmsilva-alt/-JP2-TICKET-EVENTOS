'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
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
 * - Dados carregados anteriormente são preservados durante retries e falhas.
 * - Carregamento global é reservado à montagem inicial sem dados; retry/atualização é local.
 * - Respostas 200 com JSON inválido, null ou envelope incorreto contam como erro da fonte.
 * - Estados vazios (lista vazia verificada) só aparecem com dados verificados.
 * - O dashboard é sincronizado com a sessão corrente (login/refresh/rotação).
 * Cobertura real: até 50 pedidos, 100 eventos e 50 organizadores por escopo.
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

const EVENT_STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Rascunho',
  PENDING_APPROVAL: 'Pendente de aprovação',
  APPROVED: 'Aprovado',
  PUBLISHED: 'Publicado',
  SUSPENDED: 'Suspenso',
  CANCELLED: 'Cancelado',
  FINISHED: 'Encerrado',
};

/* ---------------- Supported states source machine ---------------- */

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

const SOURCE_LABEL_LOADING: Record<SourceKey, string> = {
  events: 'Carregando eventos…',
  orders: 'Carregando pedidos…',
  finance: 'Carregando indicadores financeiros…',
  organizers: 'Carregando organizadores…',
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

/** Skip when not permitted (drops any stale, now-unauthorized data); otherwise keep
 * previously loaded data while the re-sync is in flight. */
function reconcile<T>(prev: SourceState<T>, permitted: boolean): SourceState<T> {
  if (!permitted) return { status: 'skipped', data: null, error: null };
  if (prev.data === null) return { status: 'loading', data: null, error: null };
  return { status: 'loading', data: prev.data, error: null };
}

/* ---------------- Response validation ---------------- */

const INVALID_RESPONSE = 'Resposta inválida do servidor.';

function isValidEventList(value: unknown): value is DashboardEventView[] {
  if (!Array.isArray(value)) return false;
  return value.every((item) => {
    if (!item || typeof item !== 'object') return false;
    const obj = item as Record<string, unknown>;
    return typeof obj.id === 'string' && typeof obj.status === 'string';
  });
}

function isValidOrderList(value: unknown): value is DashboardOrder[] {
  if (!Array.isArray(value)) return false;
  return value.every((item) => {
    if (!item || typeof item !== 'object') return false;
    const obj = item as Record<string, unknown>;
    return typeof obj.id === 'string' && typeof obj.status === 'string' && typeof obj.createdAt === 'string';
  });
}

function isValidOrganizerList(value: unknown): value is DashboardOrganizer[] {
  if (!Array.isArray(value)) return false;
  return value.every((item) => {
    if (!item || typeof item !== 'object') return false;
    const obj = item as Record<string, unknown>;
    return typeof obj.id === 'string' && typeof obj.status === 'string';
  });
}

function isValidFinanceSummary(value: unknown): value is FinanceSummary {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  if (typeof obj.grossCents !== 'string') return false;
  if (typeof obj.netRevenueCents !== 'string') return false;
  if (typeof obj.platformFeeCents !== 'string') return false;
  if (typeof obj.pspFeeCents !== 'string') return false;
  if (typeof obj.refundAdjustmentCents !== 'string') return false;
  if (typeof obj.entryCount !== 'number') return false;
  const refunds = obj.refunds;
  if (!refunds || typeof refunds !== 'object') return false;
  const r = refunds as Record<string, unknown>;
  return typeof r.requested === 'number' && typeof r.completed === 'number' && typeof r.rejected === 'number';
}

/** Returns the items/data array of the envelope, or null when the envelope is missing/invalid. */
function envelopeItems(value: unknown, key: 'items' | 'data'): unknown[] | null {
  if (!value || typeof value !== 'object') return null;
  const envelope = value as Record<string, unknown>;
  return Array.isArray(envelope[key]) ? (envelope[key] as unknown[]) : null;
}

function canReadForKey(key: SourceKey, events: boolean, orders: boolean, finance: boolean, organizers: boolean): boolean {
  return key === 'events' ? events
    : key === 'orders' ? orders
      : key === 'finance' ? finance
        : organizers;
}

export interface AdminDashboardProps {
  session: SessionResponse;
}

function SourceSyncing({ label, compact }: { label: string; compact?: boolean }) {
  return (
    <div className={`mp-syncing${compact ? ' mp-syncing--compact' : ''}`} role="status" aria-live="polite">
      <span className="mp-syncing-spinner" aria-hidden="true" />
      <span className="mp-syncing-text">{label}</span>
    </div>
  );
}

function SourceErrorInline({ label, message, onRetry }: { label: string; message: string; onRetry: () => void }) {
  return (
    <div className="mp-syncing mp-syncing--error" role="status" aria-live="polite">
      <span className="mp-syncing-text">{label} indisponível: {message}</span>
      <button type="button" className="mp-alert-retry" onClick={onRetry}>Tentar novamente</button>
    </div>
  );
}

export function AdminDashboard({ session }: AdminDashboardProps) {
  const permissions = session.permissions;
  const canReadEvents = permissions.includes('events.read.internal');
  const canReadFinance = permissions.includes('finance.read.internal');
  const canReadOrders = permissions.includes('orders.read');
  const canReadOrganizers = permissions.includes('organizers.read');

  const [states, setStates] = useState<DashboardStates>(() => initialStates(permissions));
  // Pending sources are tagged with the session generation that owns them —
  // a stale generation's finally block can never remove a fresh request's marker.
  const [pending, setPending] = useState<ReadonlyMap<SourceKey, number>>(new Map());
  // Incremented on every session change; stale fetch results from an older
  // generation are discarded so they cannot overwrite the current session's data.
  const sessionGenerationRef = useRef(0);


  const fetchKey = useCallback(async (key: SourceKey, generation: number) => {
    if (!canReadForKey(key, canReadEvents, canReadOrders, canReadFinance, canReadOrganizers)) return;

    setPending(prev => new Map(prev).set(key, generation));
    // Keep previously loaded data while the re-sync is in flight — nothing is erased.
    setStates(prev => ({ ...prev, [key]: { ...prev[key], status: 'loading' as const, error: null } }));

    try {
      if (key === 'events') {
        const result = await apiFetch<{ items?: unknown[] }>(`/events?limit=${EVENTS_LIMIT}`);
        const items = envelopeItems(result, 'items');
        if (items === null || !isValidEventList(items)) throw new Error(INVALID_RESPONSE);
        if (generation !== sessionGenerationRef.current) return;
        setStates(prev => ({ ...prev, events: { status: 'ready', data: items, error: null } }));
        return;
      }
      if (key === 'orders') {
        const result = await apiFetch<{ data?: unknown[] }>(`/orders?limit=${ORDERS_LIMIT}`);
        const items = envelopeItems(result, 'data');
        if (items === null || !isValidOrderList(items)) throw new Error(INVALID_RESPONSE);
        if (generation !== sessionGenerationRef.current) return;
        setStates(prev => ({ ...prev, orders: { status: 'ready', data: items, error: null } }));
        return;
      }
      if (key === 'finance') {
        const result = await apiFetch<FinanceSummary>('/finance/summary');
        if (!isValidFinanceSummary(result)) throw new Error(INVALID_RESPONSE);
        if (generation !== sessionGenerationRef.current) return;
        setStates(prev => ({ ...prev, finance: { status: 'ready', data: result, error: null } }));
        return;
      }
      const result = await apiFetch<{ items?: unknown[] }>(`/organizers?limit=${ORGANIZERS_LIMIT}`);
      const items = envelopeItems(result, 'items');
      if (items === null || !isValidOrganizerList(items)) throw new Error(INVALID_RESPONSE);
      if (generation !== sessionGenerationRef.current) return;
      setStates(prev => ({ ...prev, organizers: { status: 'ready', data: items, error: null } }));
    } catch (reason: unknown) {
      if (generation !== sessionGenerationRef.current) return;
      setStates(prev => ({
        ...prev,
        [key]: { ...prev[key], status: 'error' as const, error: adminErrorMessage(reason, SOURCE_ERROR_FALLBACK[key]) },
      }));
    } finally {
      // Only clear state owned by this run — a stale generation never removes
      // the marker of the request that currently owns the source.
      setPending(prev => {
        if (prev.get(key) !== generation) return prev;
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
    }
  }, [canReadEvents, canReadOrders, canReadFinance, canReadOrganizers]);

  // Sync to the CURRENT session — mount and every session/rotation change.
  useEffect(() => {
    const generation = ++sessionGenerationRef.current;
    setStates(prev => ({
      events: reconcile(prev.events, canReadEvents),
      orders: reconcile(prev.orders, canReadOrders),
      finance: reconcile(prev.finance, canReadFinance),
      organizers: reconcile(prev.organizers, canReadOrganizers),
    }));
    // Sources whose permission was revoked no longer belong to the pending set —
    // their markers cannot be owned by the current generation.
    setPending(prev => {
      const next = new Map(prev);
      (['events', 'orders', 'finance', 'organizers'] as SourceKey[]).forEach((key) => {
        if (!canReadForKey(key, canReadEvents, canReadOrders, canReadFinance, canReadOrganizers)) next.delete(key);
      });
      return next;
    });
    void Promise.all(
      (['events', 'orders', 'finance', 'organizers'] as SourceKey[])
        .filter((key) => canReadForKey(key, canReadEvents, canReadOrders, canReadFinance, canReadOrganizers))
        .map((key) => fetchKey(key, generation)),
    );
    // Re-renders with the same session and the same fetcher must not re-fetch.
  }, [session, fetchKey]);

  // A retry re-fetches ONLY the sources that failed — ready data is preserved untouched.
  const retryFailed = useCallback(() => {
    const generation = sessionGenerationRef.current;
    const failed = (Object.keys(states) as SourceKey[]).filter((key) => states[key].status === 'error');
    void Promise.all(failed.map((key) => fetchKey(key, generation)));
  }, [states, fetchKey]);

  const retrySource = useCallback((key: SourceKey) => {
    void fetchKey(key, sessionGenerationRef.current);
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

  /* ---- availability / presentation ---- */

  const failedKeys = (Object.keys(states) as SourceKey[]).filter((key) => states[key].status === 'error');
  const failedLabels = failedKeys.map((key) => SOURCE_LABEL[key]);
  // Global loading only for the initial mount — no data on screen yet and nothing failed.
  const stillInitializing = (Object.keys(states) as SourceKey[]).every((key) => {
    const s = states[key];
    if (s.status === 'skipped') return true;
    return s.status === 'loading' && s.data === null;
  });
  const refreshingKeys = [...pending.keys()];
  const syncingNote = stillInitializing || refreshingKeys.length === 0
    ? null
    : `Atualizando: ${refreshingKeys.map((key) => SOURCE_LABEL[key]).join(', ')}…`;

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

      {stillInitializing ? (
        <LoadingState label="Carregando visão geral…" />
      ) : (
        <>
          {syncingNote ? (
            <p className="mp-syncing-note" role="status" aria-live="polite">{syncingNote}</p>
          ) : null}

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
            {canReadEvents && pending.has('events') && states.events.data === null && (
              <SourceSyncing label={SOURCE_LABEL_LOADING.events} />
            )}
            {canReadEvents && pending.has('events') && states.events.data !== null && (
              <SourceSyncing label="Atualizando eventos…" compact />
            )}
            {canReadEvents && states.events.status === 'error' && states.events.data !== null && (
              <SourceErrorInline label="Eventos" message={states.events.error ?? ''} onRetry={() => retrySource('events')} />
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
            {canReadOrders && pending.has('orders') && states.orders.data === null && (
              <SourceSyncing label={SOURCE_LABEL_LOADING.orders} />
            )}
            {canReadOrders && pending.has('orders') && states.orders.data !== null && (
              <SourceSyncing label="Atualizando pedidos…" compact />
            )}
            {canReadOrders && states.orders.status === 'error' && states.orders.data !== null && (
              <SourceErrorInline label="Pedidos" message={states.orders.error ?? ''} onRetry={() => retrySource('orders')} />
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
            {canReadOrganizers && pending.has('organizers') && states.organizers.data === null && (
              <SourceSyncing label={SOURCE_LABEL_LOADING.organizers} />
            )}
            {canReadOrganizers && pending.has('organizers') && states.organizers.data !== null && (
              <SourceSyncing label="Atualizando organizadores…" compact />
            )}
            {canReadOrganizers && states.organizers.status === 'error' && states.organizers.data !== null && (
              <SourceErrorInline label="Organizadores" message={states.organizers.error ?? ''} onRetry={() => retrySource('organizers')} />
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
            {canReadFinance && pending.has('finance') && states.finance.data === null && (
              <SourceSyncing label={SOURCE_LABEL_LOADING.finance} />
            )}
            {canReadFinance && pending.has('finance') && states.finance.data !== null && (
              <SourceSyncing label="Atualizando indicadores financeiros…" compact />
            )}
            {canReadFinance && states.finance.status === 'error' && states.finance.data !== null && (
              <SourceErrorInline label="Financeiro" message={states.finance.error ?? ''} onRetry={() => retrySource('finance')} />
            )}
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
                        <StatusPill status={event.status} labels={EVENT_STATUS_LABEL} />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
            {canReadEvents && pending.has('events') && states.events.data === null && (
              <section className="mp-attention-block" aria-labelledby="upcoming-title">
                <h3 id="upcoming-title">Próximos eventos publicados</h3>
                <SourceSyncing label={SOURCE_LABEL_LOADING.events} />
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
            {canReadOrders && pending.has('orders') && states.orders.data === null && (
              <section className="mp-attention-block" aria-labelledby="pending-orders-title">
                <h3 id="pending-orders-title">Pedidos que exigem atenção</h3>
                <SourceSyncing label={SOURCE_LABEL_LOADING.orders} />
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
            {canReadOrganizers && pending.has('organizers') && states.organizers.data === null && (
              <section className="mp-attention-block" aria-labelledby="organizers-attention-title">
                <h3 id="organizers-attention-title">Organizadores precisando de ação</h3>
                <SourceSyncing label={SOURCE_LABEL_LOADING.organizers} />
              </section>
            )}
          </div>
        </>
      )}
    </section>
  );
}
