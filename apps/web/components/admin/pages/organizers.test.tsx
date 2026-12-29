// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionResponse } from '@jp2/contracts';
import { AdminDataContext, type AdminDataContext as Ctx } from '../admin-context';
import { OrganizersPage } from './organizers';

afterEach(cleanup);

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

const organizers = [
  { id: 'org-1', legalName: 'Exemplo Ltda', tradeName: null, status: 'APPROVED', version: 3, isFictitious: false },
  { id: 'org-2', legalName: 'Empresa Fictícia', tradeName: 'Empresa F', status: 'PENDING_VALIDATION', version: 7, isFictitious: true },
];

function renderPage(permissions: string[], dataOverrides: Partial<Ctx> = {}) {
  const context: Ctx = {
    session: session(permissions),
    organizers,
    events: [],
    dataError: null,
    retryData: vi.fn(),
    refreshSession: vi.fn(),
    logout: vi.fn(),
    busy: false,
    dataLoading: false,
    homologation: false,
    ...dataOverrides,
  };
  return render(
    <AdminDataContext.Provider value={context}>
      <OrganizersPage />
    </AdminDataContext.Provider>,
  );
}

describe('OrganizersPage', () => {
  it('renders the organizers from the session scope when readable', () => {
    renderPage(['organizers.read']);
    expect(screen.getByText('Exemplo Ltda')).toBeTruthy();
    expect(screen.getByText('Empresa F')).toBeTruthy();
    expect(screen.getByText('APPROVED')).toBeTruthy();
  });

  it('renders the permission notice and NO data when the session lacks organizers.read', () => {
    renderPage(['events.read.internal']);
    expect(screen.getByText('Sem permissão')).toBeTruthy();
    expect(screen.getByText(/organizers\.read/)).toBeTruthy();
    // no organizers rows leaked
    expect(screen.queryByText('Exemplo Ltda')).toBeNull();
    expect(screen.queryByText('Empresa F')).toBeNull();
  });

  it('renders the verified-empty state when the scope is empty', () => {
    renderPage(['organizers.read'], { organizers: [] });
    expect(screen.getByText('Nenhum organizador no escopo')).toBeTruthy();
  });

  it('renders API-failure state instead of a fake empty state', () => {
    renderPage(['organizers.read'], { organizers: [], dataError: 'Falha ao carregar organizadores.' });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});
