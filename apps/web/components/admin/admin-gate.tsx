'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError, apiFetch } from '../../lib/api';
import { adminErrorMessage } from '../../lib/admin-errors';
import { AdminShell } from '../admin-shell';
import { AdminLogin, PasswordChangePanel } from '../admin-login';
import { INSTITUTIONAL_HEADER_IDENTITY } from '../../lib/identity';
import { EnvironmentChip } from './environment-chip';
import { AdminDataProvider, type AdminDataContext as AdminDataContextValue, type OrganizerRef, type EventRef } from './admin-context';
import { buildAdminModules } from './modules';

function errorMessage(error: unknown): string {
  return adminErrorMessage(error, 'Não foi possível concluir a operação.');
}

/**
 * Admin gate — the authenticated shell that every /admin route passes through.
 * Owns the session lifecycle (verify / refresh / logout / password / MFA) and
 * the data every page reads (organizers, internal events). It renders the
 * persistent shell (sidebar + institutional header) around the active route.
 */
export function AdminGate({ children }: { children: ReactNode }) {
  const homologationMode = process.env.NEXT_PUBLIC_HOMOLOGACAO_MODE === 'true';
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [organizers, setOrganizers] = useState<OrganizerRef[]>([]);
  const [events, setEvents] = useState<EventRef[]>([]);
  const [dataError, setDataError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dataLoading, setDataLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch<SessionResponse>('/auth/session').then((result) => {
      if (active) setSession(result);
    }).catch((reason: unknown) => {
      if (active && (!(reason instanceof ApiError) || reason.problem.status !== 401)) setError(errorMessage(reason));
    }).finally(() => { if (active) setLoadingSession(false); });
    return () => { active = false; };
  }, []);

  async function loadData(current: SessionResponse) {
    setDataError(null);
    setDataLoading(true);
    try {
      if (current.permissions.includes('organizers.read')) {
        const result = await apiFetch<{ items: OrganizerRef[] }>('/organizers?limit=50');
        setOrganizers(result.items);
      } else {
        setOrganizers([]);
      }
      if (current.permissions.includes('events.read.internal')) {
        const result = await apiFetch<{ items: EventRef[] }>('/events?limit=50');
        setEvents(result.items);
      } else {
        setEvents([]);
      }
    } catch (reason) {
      setDataError(errorMessage(reason));
    } finally {
      setDataLoading(false);
    }
  }

  useEffect(() => {
    if (!session || session.passwordChangeRequired || (session.mfaRequired && !session.user.mfaVerified)) {
      setOrganizers([]);
      setEvents([]);
      setDataLoading(false);
      return;
    }
    void loadData(session);
  }, [session]);

  async function logout() {
    setBusy(true); setError(null);
    try {
      await apiFetch<void>('/auth/logout', { method: 'POST', body: {} });
      setSession(null); setOrganizers([]); setEvents([]); setDataError(null);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function refreshSession() {
    setBusy(true); setError(null);
    try { setSession(await apiFetch<SessionResponse>('/auth/session/refresh', { method: 'POST', body: {} })); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  const context = useMemo<AdminDataContextValue>(() => ({
    session: session!,
    organizers,
    events,
    dataError,
    retryData: () => session ? loadData(session) : Promise.resolve(),
    refreshSession,
    logout,
    busy,
    dataLoading,
    homologation: homologationMode,
  }), [session, organizers, events, dataError, busy, dataLoading]);

  if (loadingSession) {
    return <p className="mp-login-loading">Verificando sessão…</p>;
  }

  if (!session) {
    return (
      <main className="mp-login-shell">
        <div className="mp-login-shell-inner">
          <p className="mp-eyebrow">Painel administrativo</p>
          <h1>Acesso à operação Master PlayX</h1>
          <p className="muted">Identidade, MFA e RBAC são verificados no servidor — nenhuma sessão é persistida pelo front.</p>
          {error && <div className="mp-alert" role="alert">{error}</div>}
          <AdminLogin homologacaoMode={homologationMode} onSession={setSession} setError={setError} />
        </div>
      </main>
    );
  }

  const passwordPending = Boolean(session.passwordChangeRequired);
  const mfaPending = Boolean(session.mfaRequired && !session.user.mfaVerified);

  if (passwordPending) {
    return (
      <main className="mp-login-shell">
        <div className="mp-login-shell-inner">
          <p className="mp-eyebrow">Painel administrativo</p>
          <h1>Acesso à operação Master PlayX</h1>
          {error && <div className="mp-alert" role="alert">{error}</div>}
          <PasswordChangePanel setError={setError} onComplete={() => setSession(null)} />
        </div>
      </main>
    );
  }

  if (mfaPending) {
    return (
      <main className="mp-login-shell">
        <div className="mp-login-shell-inner">
          <p className="mp-eyebrow">Verificação de identidade</p>
          <h1>Verificação MFA necessária</h1>
          {error && <div className="mp-alert" role="alert">{error}</div>}
          <AdminLogin session={session} onSession={setSession} setError={setError} />
        </div>
      </main>
    );
  }

  const modules = buildAdminModules(session);

  return (
    <AdminDataProvider context={context}>
      <AdminShell
        title={INSTITUTIONAL_HEADER_IDENTITY.title}
        subtitle={INSTITUTIONAL_HEADER_IDENTITY.email}
        onLogout={logout}
        onLogoutBusy={busy}
        modules={modules}
        environmentChip={<EnvironmentChip />}
      >
        {error && <div className="mp-alert" role="alert" style={{ marginBottom: 16 }}>{error}</div>}
        {children}
      </AdminShell>
    </AdminDataProvider>
  );
}
