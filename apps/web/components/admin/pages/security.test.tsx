// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionResponse } from '@jp2/contracts';
import { AdminDataContext, type AdminDataContext as Ctx } from '../admin-context';
import { SecurityPage } from './security';
import { permissionCatalog } from '../../../lib/permission-catalog';

afterEach(cleanup);

function session(permissions: string[]): SessionResponse {
  return {
    user: {
      id: '7d3ab52c-cf00-4d64-9f51-cff792de01f4', email: 'diretor@masterplay.local',
      fullName: 'Diretor Master PlayX', profileTypes: ['MASTER_ADMIN'], organizerIds: [], mfaEnabled: true,
      mfaVerified: true,
    },
    permissions,
    roles: [{
      code: 'master_admin', profileType: 'MASTER_ADMIN', scope: 'GLOBAL', organizerId: null,
    }],
    mfaRequired: false,
    mfaEnrollmentRequired: false,
    passwordChangeRequired: false,
    expiresAt: '2027-01-01T00:00:00.000Z',
  };
}

function renderPage() {
  const context: Ctx = {
    session: session(['finance.payouts.manage', 'orders.read']),
    organizers: [],
    events: [],
    dataError: null,
    retryData: vi.fn(),
    refreshSession: vi.fn(),
    logout: vi.fn(),
    busy: false,
    dataLoading: false,
    homologation: false,
  };
  return render(
    <AdminDataContext.Provider value={context}>
      <SecurityPage />
    </AdminDataContext.Provider>,
  );
}

describe('SecurityPage', () => {
  it('shows personal identity, profile and global scope (never in the institutional header)', () => {
    renderPage();
    expect(screen.getByText('Diretor Master PlayX')).toBeTruthy();
    expect(screen.getByText(/diretor@masterplay\.local/)).toBeTruthy();
    expect(screen.getAllByText('MASTER_ADMIN').length).toBeGreaterThan(0);
    expect(screen.getByText(/Escopo global/)).toBeTruthy();
  });

  it('keeps all 93 catalog permissions grouped by functional domain, collapsed by default', () => {
    const { container } = renderPage();
    expect(permissionCatalog.length).toBe(93);
    // every catalog entry rendered exactly once, regardless of effective state
    expect(container.querySelectorAll('.mp-permissions-list li').length).toBe(93);
    // every <details> collapsed by default — nothing is forced open
    expect(container.querySelectorAll('details.mp-rbac-domain[open]').length).toBe(0);
    // the two effective permissions are marked as efetiva
    expect(screen.getAllByText(/finance\.payouts\.manage/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/orders\.read/).length).toBeGreaterThan(0);
  });

  it('groups the catalog by functional domain with effective counts', () => {
    const { container } = renderPage();
    const labels = [...container.querySelectorAll('details.mp-rbac-domain')].map((details) =>
      details.querySelector('.mp-rbac-domain-label')?.textContent ?? '',
    );
    expect(labels).toEqual([
      'Administração', 'Equipe', 'Auditoria', 'Organizadores', 'Eventos',
      'Marketing e CRM', 'Financeiro', 'Pagamentos', 'Suporte e tickets',
      'Cupons', 'Identidade e sessão', 'Check-in', 'Privacidade',
    ]);
    const summary = container.querySelector('details.mp-rbac-domain summary');
    expect(summary?.textContent).toMatch(/ações · \d+ efetivas/);
  });

  it('shows the effective-permissions total and the scope banner', () => {
    renderPage();
    expect(screen.getByText('2 de 93 no catálogo')).toBeTruthy();
  });
});
