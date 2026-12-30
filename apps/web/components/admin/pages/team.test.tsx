// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionResponse } from '@jp2/contracts';
import { AdminDataContext, type AdminDataContext as Ctx } from '../admin-context';
import { TeamPage } from './team';

vi.mock('../../../lib/api', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../../lib/api')>();
  return { ...mod, apiFetch: vi.fn() };
});
import { apiFetch } from '../../../lib/api';

/**
 * Team page — the profile select is controlled and the persisted value is
 * authoritative: a select value is never shown as persisted until the backend
 * confirms. On error the select restores the persisted value and a clear
 * message is shown.
 */

const MEMBER_ID = 'socio-11111111-1111-4111-8111-111111111111';

function session(): SessionResponse {
  return {
    user: {
      id: '7d3ab52c-cf00-4d64-9f51-cff792de01f4', email: 'diretor@masterplay.local',
      fullName: 'Diretor Master PlayX', profileTypes: ['MASTER_ADMIN'], organizerIds: [], mfaEnabled: true,
      mfaVerified: true,
    },
    permissions: ['identity.users.manage'],
    roles: [],
    mfaRequired: false,
    mfaEnrollmentRequired: false,
    passwordChangeRequired: false,
    expiresAt: '2027-01-01T00:00:00.000Z',
  };
}

function member(profile: string | null) {
  return {
    id: MEMBER_ID,
    email: 'socio@test.local',
    fullName: 'Sōcio de Teste',
    status: 'ACTIVE',
    profile,
    roleCode: profile ? `TEAM_${profile}` : 'TEAM_CONSULTA',
    grantedAt: '2026-12-01T10:00:00.000Z',
    mfaEnabled: true,
    lastLoginAt: null,
  };
}

function context(): Ctx {
  return {
    session: session(),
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
}

function renderPage() {
  const result = render(
    <AdminDataContext.Provider value={context()}>
      <TeamPage />
    </AdminDataContext.Provider>,
  );
  return result;
}

const apiFetchMock = vi.mocked(apiFetch);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('TeamPage — profile select (controlled, persisted-authoritative)', () => {
  beforeEach(() => {
    // Default: all admin reads resolve; individual tests override.
    apiFetchMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/team/members/suspended')) return { items: [] };
      if (path.startsWith('/team/invites')) return { items: [] };
      if (path.startsWith('/team/members')) return { items: [member('CONSULTA')] };
      throw new Error(`unexpected call: ${path}`);
    });
  });

  async function openMembersTab() {
    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: /sócios atuais/i }));
    // wait for the members table to render
    const select = await screen.findByLabelText(/Alterar perfil de socio@test\.local/i);
    return select as HTMLSelectElement;
  }

  it('starts from the persisted value and shows the backend-persisted profile after confirmation', async () => {
    apiFetchMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.startsWith('/team/invites')) return { items: [] };
      if (path.startsWith('/team/members/') && init?.method === 'POST') {
        // the backend persists the new profile — the response echoes it
        return { id: MEMBER_ID, profile: 'EVENTOS', roleCode: 'TEAM_EVENTOS' };
      }
      if (path.startsWith('/team/members')) return { items: [member('CONSULTA')] };
      throw new Error(`unexpected call: ${path}`);
    });

    const select = await openMembersTab();
    expect(select.value).toBe('CONSULTA');

    // The user picks a different profile — the backend confirms it.
    fireEvent.change(select, { target: { value: 'EVENTOS' } });

    await waitFor(() => expect(select.value).toBe('EVENTOS'));
    // The notice confirms the change (never an unverified optimistic state).
    expect(await screen.findByText(/Perfil de socio@test\.local alterado para Eventos/i)).toBeTruthy();
  });

  it('lists active members with a profile select but never profile changes for suspended members', async () => {
    apiFetchMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/team/members/suspended')) {
        return { items: [{ id: 'suspended-1', email: 'suspenso@test.local', fullName: 'Suspenso Teste', status: 'SUSPENDED' }] };
      }
      if (path.startsWith('/team/invites')) return { items: [] };
      if (path.startsWith('/team/members')) return { items: [member('CONSULTA')] };
      throw new Error(`unexpected call: ${path}`);
    });
    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: /sócios atuais/i }));

    // The active member keeps its select.
    expect(await screen.findByLabelText(/Alterar perfil de socio@test\.local/i)).toBeTruthy();
    // The suspended member is rendered with restore + revoke actions...
    expect(await screen.findByText('Suspenso Teste')).toBeTruthy();
    const heading = await screen.findByRole('heading', { name: 'Sócios suspensos' });
    const suspendedSection = heading.closest('.mp-team-suspended');
    expect(suspendedSection).not.toBeNull();
    expect(within(suspendedSection as HTMLElement).getByRole('button', { name: 'Restaurar' })).toBeTruthy();
    expect(within(suspendedSection as HTMLElement).getByRole('button', { name: /Revogar acesso/i })).toBeTruthy();
    // ... and never a profile select.
    expect(screen.queryByLabelText(/Alterar perfil de suspenso@test\.local/i)).toBeNull();
  });

  it('restores the persisted value and shows the message when the backend rejects', async () => {
    apiFetchMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.startsWith('/team/invites')) return { items: [] };
      if (path.startsWith('/team/members/') && init?.method === 'POST') {
        // the backend refuses — the select must never show the unpersisted value
        throw new Error('TEAM_ACCESS_NOT_ACTIVE');
      }
      if (path.startsWith('/team/members')) return { items: [member('CONSULTA')] };
      throw new Error(`unexpected call: ${path}`);
    });

    const select = await openMembersTab();
    expect(select.value).toBe('CONSULTA');

    fireEvent.change(select, { target: { value: 'EVENTOS' } });

    await waitFor(() => expect(select.value).toBe('CONSULTA'));
    expect(await screen.findByText(/Não foi possível alterar o perfil/i)).toBeTruthy();
  });
});
