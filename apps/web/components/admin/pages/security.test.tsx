// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
    roles: [],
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
  it('shows personal identity in the security section (never in the institutional header)', () => {
    renderPage();
    expect(screen.getByText('Diretor Master PlayX')).toBeTruthy();
    expect(screen.getByText(/diretor@masterplay\.local/)).toBeTruthy();
  });

  it('keeps the 93 permission ids hidden behind an advanced action', () => {
    const { container } = renderPage();
    expect(permissionCatalog.length).toBe(93);
    expect(screen.getByText(/Ver 93 permissões avançadas/)).toBeTruthy();
    // hidden by default — no catalog <code> elements yet
    expect(container.querySelectorAll('code').length).toBe(0);
    expect(screen.queryByText('identity.session.read')).toBeNull();
    fireEvent.click(screen.getByText(/Ver 93 permissões avançadas/));
    // after toggle: full catalog visible with the session granted marked as efetiva
    expect(screen.getAllByText('finance.payouts.manage').length).toBeGreaterThan(0);
    expect(screen.getAllByText('orders.read').length).toBeGreaterThan(0);
    expect(screen.getByText('identity.session.read')).toBeTruthy();
    // catalog total matches the source of truth
    expect(container.querySelectorAll('.mp-permissions-list li').length).toBe(93);
  });
});
