// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SessionResponse } from '@jp2/contracts';
import { orderListQuerySchema } from '@jp2/contracts';
import { AdminDashboard, ORDERS_LIMIT, PENDING_ORDER_STATUSES } from './admin-dashboard';
import { apiFetch } from '../lib/api';

vi.mock('../lib/api', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../lib/api')>();
  return { ...mod, apiFetch: vi.fn() };
});

const apiFetchMock = vi.mocked(apiFetch);

function session(permissions: string[]): SessionResponse {
  return {
    user: {
      id: '7d3ab52c-cf00-4d64-9f51-cff792de01f4', email: 'admin@masterplay.local',
      fullName: 'Master Admin', profileTypes: ['MASTER_ADMIN'], organizerIds: [], mfaEnabled: true,
      mfaVerified: true,
    },
    permissions,
    roles: [],
    mfaRequired: false,
    mfaEnrollmentRequired: false,
    passwordChangeRequired: false,
    expiresAt: '2027-01-01T00:00:00.000Z',
  };
}

const ALL_PERMISSIONS = ['events.read.internal', 'orders.read', 'organizers.read', 'finance.read.internal'];

const futureEvent = (id: string, status: string, title = 'Evento') => ({
  id,
  title,
  slug: `evento-${id}`,
  status,
  startsAt: '2027-06-01T00:00:00.000Z',
});

function summary(overrides: Partial<{ grossCents: string; netRevenueCents: string; platformFeeCents: string; pspFeeCents: string; refundAdjustmentCents: string; entryCount: number; requested: number; completed: number; rejected: number }> = {}) {
  return {
    grossCents: overrides.grossCents ?? '100000',
    netRevenueCents: overrides.netRevenueCents ?? '70000',
    platformFeeCents: overrides.platformFeeCents ?? '15000',
    pspFeeCents: overrides.pspFeeCents ?? '5000',
    refundAdjustmentCents: overrides.refundAdjustmentCents ?? '25000',
    entryCount: overrides.entryCount ?? 2,
    refunds: {
      requested: overrides.requested ?? 3,
      completed: overrides.completed ?? 1,
      rejected: overrides.rejected ?? 1,
    },
  };
}

function mockRoutes(overrides: {
  events?: { status: 'ok'; data: unknown[] } | { status: 'fail'; error?: Error };
  orders?: { status: 'ok'; data: unknown[] } | { status: 'fail'; error?: Error };
  finance?: { status: 'ok'; data?: unknown } | { status: 'fail'; error?: Error };
  organizers?: { status: 'ok'; data: unknown[] } | { status: 'fail'; error?: Error };
}) {
  apiFetchMock.mockImplementation(async (path: string) => {
    if (path.startsWith('/events')) {
      const route = overrides.events ?? { status: 'ok' as const, data: [] as unknown[] };
      if (route.status === 'fail') throw route.error ?? new Error('eventos boom');
      return { items: route.data };
    }
    if (path.startsWith('/orders')) {
      const route = overrides.orders ?? { status: 'ok' as const, data: [] as unknown[] };
      if (route.status === 'fail') throw route.error ?? new Error('pedidos boom');
      return { data: route.data };
    }
    if (path.startsWith('/finance/summary')) {
      const route = overrides.finance ?? { status: 'ok' as const, data: summary() };
      if (route.status === 'fail') throw route.error ?? new Error('financeiro boom');
      return route.data;
    }
    if (path.startsWith('/organizers')) {
      const route = overrides.organizers ?? { status: 'ok' as const, data: [] as unknown[] };
      if (route.status === 'fail') throw route.error ?? new Error('organizadores boom');
      return { items: route.data };
    }
    throw new Error(`unexpected path: ${path}`);
  });
}

function callCountFor(pathPrefix: string): number {
  return apiFetchMock.mock.calls.filter(([p]) => String(p).startsWith(pathPrefix)).length;
}

describe('AdminDashboard', () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it('renders nothing for an operator with no admin read permissions', () => {
    const html = renderToStaticMarkup(<AdminDashboard session={session([])} />);
    expect(html).toBe('');
  });

  it('renders heading and loading state for an internal operator', () => {
    const html = renderToStaticMarkup(<AdminDashboard session={session(['events.read.internal', 'orders.read'])} />);
    expect(html).toContain('Visão geral do negócio');
    expect(html).toContain('Carregando visão geral');
    expect(html).not.toContain('0,00');
  });

  it('requests orders within the /orders contract (limit <= 50) — no VALIDATION_ERROR', () => {
    expect(ORDERS_LIMIT).toBeLessThanOrEqual(50);
    expect(orderListQuerySchema.safeParse({ limit: ORDERS_LIMIT }).success).toBe(true);
    expect(orderListQuerySchema.safeParse({ limit: 100 }).success).toBe(false);
  });

  it('documents supported payment-queue states and passes them to the filter', () => {
    expect(PENDING_ORDER_STATUSES).not.toContain('PENDING');
    expect(PENDING_ORDER_STATUSES).not.toContain('PROCESSING');
    expect(PENDING_ORDER_STATUSES).not.toContain('REQUIRES_ACTION');
    expect(PENDING_ORDER_STATUSES).toEqual(['PENDING_PAYMENT', 'PAYMENT_REVIEW']);
  });
});

describe('AdminDashboard — failed sources, honest states', () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows unavailability for a failed source — never zero — while keeping other sources available', async () => {
    mockRoutes({
      events: { status: 'fail', error: new Error('eventos indisponíveis agora') },
      orders: { status: 'ok', data: [{ id: 'order-1234', status: 'PENDING_PAYMENT', createdAt: '2027-06-01T00:00:00.000Z' }] },
      organizers: { status: 'ok', data: [{ id: 'org-1', legalName: 'Org Um', tradeName: null, status: 'DRAFT', version: 1 }] },
      finance: { status: 'ok', data: summary() },
    });

    render(<AdminDashboard session={session(ALL_PERMISSIONS)} />);

    // The failed source is announced, not counted as zero
    expect(await screen.findByText('Eventos indisponíveis')).toBeTruthy();
    expect(screen.getByText('Indicadores indisponíveis: Eventos', { exact: false })).toBeTruthy();

    // Failed events must not render KPIs or empty-states as confirmed zeros
    expect(screen.queryByText('Eventos no escopo')).toBeNull();
    expect(screen.queryByText('Publicado(s)')).toBeNull();
    expect(screen.queryByText('Nenhum evento publicado com data futura')).toBeNull();

    // Other sources remain visible with real data
    expect(screen.getByText('Pedidos (amostra)')).toBeTruthy();
    expect(screen.getByText('Faturamento bruto')).toBeTruthy();
    expect(screen.getByText('Rascunhos')).toBeTruthy();
  });

  it('retry button re-fetches only the failed source and preserves ready data', async () => {
    let eventsCalls = 0;
    apiFetchMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/events')) {
        eventsCalls += 1;
        if (eventsCalls === 1) throw new Error('eventos indisponíveis agora');
        return { items: [{ id: 'ev-1', title: 'Festival', slug: 'festival', status: 'PUBLISHED', startsAt: '2027-06-01T00:00:00.000Z' }] };
      }
      if (path.startsWith('/orders')) return { data: [{ id: 'order-1', status: 'PENDING_PAYMENT', createdAt: '2027-06-01T00:00:00.000Z' }] };
      if (path.startsWith('/finance/summary')) return summary();
      if (path.startsWith('/organizers')) return { items: [] };
      throw new Error(`unexpected path: ${path}`);
    });

    render(<AdminDashboard session={session(ALL_PERMISSIONS)} />);

    // Failed events announced
    expect(await screen.findByText('Eventos indisponíveis')).toBeTruthy();
    const ordersBefore = callCountFor('/orders');
    const financeBefore = callCountFor('/finance/summary');
    const organizersBefore = callCountFor('/organizers');
    expect(ordersBefore).toBe(1);

    // Click the per-source retry button for events only
    const eventsBlock = screen.getByLabelText('Eventos indisponíveis');
    fireEvent.click(eventsBlock.querySelector('button') as HTMLButtonElement);

    // After retry: events resolved — KPIs return; ready data untouched; only events re-fetched
    await waitFor(() => {
      expect(screen.queryByText('Eventos indisponíveis')).toBeNull();
      expect(screen.getByText('Eventos no escopo')).toBeTruthy();
    });
    expect(callCountFor('/events')).toBeGreaterThanOrEqual(2);
    expect(callCountFor('/orders')).toBe(ordersBefore);
    expect(callCountFor('/finance/summary')).toBe(financeBefore);
    expect(callCountFor('/organizers')).toBe(organizersBefore);
  });

  it('retry banner re-fetches failed sources including organizers', async () => {
    mockRoutes({
      events: { status: 'ok', data: [futureEvent('ev-1', 'PUBLISHED')] },
      orders: { status: 'ok', data: [] },
      finance: { status: 'ok', data: summary() },
      organizers: { status: 'fail', error: new Error('organizadores falhou') },
    });

    render(<AdminDashboard session={session(ALL_PERMISSIONS)} />);

    expect(await screen.findByText('Organizadores indisponíveis')).toBeTruthy();
    const organizersBefore = callCountFor('/organizers');

    // Click the top-level retry banner
    const banner = screen.getByText('Indicadores indisponíveis: Organizadores', { exact: false }).closest('.mp-alert') as HTMLElement;
    const retryButton = banner.querySelector('button[type="button"]') as HTMLButtonElement;
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(screen.queryByText('Organizadores indisponíveis')).toBeNull();
    });
    expect(callCountFor('/organizers')).toBeGreaterThan(organizersBefore);
  });
});

describe('AdminDashboard — verified data rendering', () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders honest empty states (verified empty), not stale data', async () => {
    mockRoutes({
      events: { status: 'ok', data: [] },
      orders: { status: 'ok', data: [] },
      finance: { status: 'ok', data: summary({ requested: 0, completed: 0, rejected: 0 }) },
      organizers: { status: 'ok', data: [] },
    });

    render(<AdminDashboard session={session(ALL_PERMISSIONS)} />);

    expect(await screen.findByText('Nenhum evento publicado com data futura')).toBeTruthy();
    expect(screen.getByText('Nenhum pedido na fila')).toBeTruthy();
    expect(screen.getByText('Nenhum organizador pendente')).toBeTruthy();
    // finance: zeros appear as verified values, not as failures
    expect(screen.getByText('Faturamento bruto')).toBeTruthy();
  });

  it('orders queue only counts PENDING_PAYMENT and PAYMENT_REVIEW', async () => {
    mockRoutes({
      events: { status: 'ok', data: [] },
      orders: {
        status: 'ok',
        data: [
          { id: 'order-aa1', status: 'PENDING_PAYMENT', createdAt: '2027-06-01T00:00:00.000Z' },
          { id: 'order-aa2', status: 'PAYMENT_REVIEW', createdAt: '2027-06-01T00:00:00.000Z' },
          { id: 'order-aa3', status: 'PENDING_PAYMENT', createdAt: '2027-06-02T00:00:00.000Z' },
          { id: 'order-bb1', status: 'PAID', createdAt: '2027-06-01T00:00:00.000Z' },
          { id: 'order-bb2', status: 'CANCELLED', createdAt: '2027-06-01T00:00:00.000Z' },
        ],
      },
      finance: { status: 'ok', data: summary() },
      organizers: { status: 'ok', data: [] },
    });

    render(<AdminDashboard session={session(ALL_PERMISSIONS)} />);

    // 3 pending orders (2 PENDING_PAYMENT + 1 PAYMENT_REVIEW) — never the paid/cancelled ones
    await waitFor(() => {
      const kpi = screen.getByText('Pedidos pendentes').closest('.mp-kpi');
      expect(kpi?.textContent ?? '').toContain('3');
    });
    expect(screen.getAllByText('Aguardando pagamento').length).toBe(2);
    expect(screen.getAllByText('Em revisão de pagamento').length).toBe(1);
    // no invented states anywhere
    expect(screen.queryByText('PENDING')).toBeNull();
    expect(screen.queryByText('PROCESSING')).toBeNull();
  });

  it('splits organizers into rascunho vs aguardando validação', async () => {
    mockRoutes({
      events: { status: 'ok', data: [] },
      orders: { status: 'ok', data: [] },
      finance: { status: 'ok', data: summary() },
      organizers: {
        status: 'ok',
        data: [
          { id: 'o-1', legalName: 'Draft Org', tradeName: null, status: 'DRAFT', version: 1 },
          { id: 'o-2', legalName: 'Draft Two', tradeName: null, status: 'DRAFT', version: 1 },
          { id: 'o-3', legalName: 'Pending Validation Org', tradeName: null, status: 'PENDING_VALIDATION', version: 1 },
          { id: 'o-4', legalName: 'Approved Org', tradeName: null, status: 'APPROVED', version: 1 },
        ],
      },
    });

    render(<AdminDashboard session={session(ALL_PERMISSIONS)} />);

    await waitFor(() => {
      const drafts = screen.getByText('Rascunhos', { selector: '.mp-kpi-label' }).closest('.mp-kpi');
      expect(drafts?.textContent ?? '').toContain('2');
      const pending = screen.getByText('Aguardando validação', { selector: '.mp-kpi-label' }).closest('.mp-kpi');
      expect(pending?.textContent ?? '').toContain('1');
    });
    // separate groups
    expect(screen.getByText('Rascunhos (2)')).toBeTruthy();
    expect(screen.getByText('Aguardando validação (1)')).toBeTruthy();
  });

  it('shows independent refunds metrics — no completion ratio — and the monetary adjustment in R$', async () => {
    mockRoutes({
      events: { status: 'ok', data: [] },
      orders: { status: 'ok', data: [] },
      finance: { status: 'ok', data: summary({ requested: 4, completed: 1, rejected: 2, refundAdjustmentCents: '25000' }) },
      organizers: { status: 'ok', data: [] },
    });

    render(<AdminDashboard session={session(ALL_PERMISSIONS)} />);

    const kpiText = (label: string) =>
      (screen.getByText(label, { selector: '.mp-kpi-label' }).closest('.mp-kpi')?.textContent ?? '').replace(/\s+/g, ' ');
    await waitFor(() => {
      expect(kpiText('Reembolsos solicitados')).toContain('4');
      expect(kpiText('Reembolsos concluídos')).toContain('1');
      expect(kpiText('Reembolsos recusados')).toContain('2');
      expect(kpiText('Ajuste de reembolsos')).toContain('R$ 250,00');
    });

    // no misleading ratio like "1/4" or "1:4"
    expect(screen.queryByText(/1\/4/)).toBeNull();
    expect(screen.queryByText(/1:4/)).toBeNull();
  });
});
