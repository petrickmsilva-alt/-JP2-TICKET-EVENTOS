'use client';

import { useEffect, useState, type FormEvent } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError, apiFetch } from '../lib/api';
import { PermissionBadges, PublicEventCard, type PublicEventView } from './views';
import { CouponsPanel } from './coupons-panel';
import { MarketingPanel } from './marketing-panel';
import { FinancePanel } from './finance-panel';
import { AdminFinancePanel } from './admin-finance-panel';
import { AdminDashboard } from './admin-dashboard';
import { EventManager } from './event-manager';
import { OnboardingPanel } from './onboarding-panel';
import { LiveActivationPanel } from './live-activation-panel';
import { CrmPanel } from './crm/crm-panel';
import { AdminShell } from './admin-shell';
import { AdminSection } from './admin-section';
import { AdminLogin } from './admin-login';

interface OrganizerView {
  id: string; legalName: string; tradeName: string | null; status: string; version: number; isFictitious: boolean;
}
interface EventView {
  id: string; title: string; slug: string; status: string; revision: number; version: number; startsAt: string;
}
interface AuditView {
  id: string; action: string; entityType: string; entityId: string | null; correlationId: string; createdAt: string;
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return `${error.problem.detail} [${error.problem.code}]`;
  return error instanceof Error ? error.message : 'Unexpected error';
}

export function Jp2App() {
  const homologacaoMode = process.env.NEXT_PUBLIC_HOMOLOGACAO_MODE === 'true';
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [organizers, setOrganizers] = useState<OrganizerView[]>([]);
  const [events, setEvents] = useState<EventView[]>([]);
  const [audit, setAudit] = useState<AuditView[]>([]);
  const [auditType, setAuditType] = useState('event');
  const [auditId, setAuditId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slug, setSlug] = useState(homologacaoMode ? 'festival-masterplay-2027' : '');
  const [publicEvent, setPublicEvent] = useState<PublicEventView | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch<SessionResponse>('/auth/session').then((result) => {
      if (active) setSession(result);
    }).catch((reason: unknown) => {
      if (active && (!(reason instanceof ApiError) || reason.problem.status !== 401)) setError(errorMessage(reason));
    }).finally(() => { if (active) setLoadingSession(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    if (!session || (session.mfaRequired && !session.user.mfaVerified)) return () => { active = false; };
    const load = async () => {
      setError(null);
      try {
        if (session.permissions.includes('organizers.read')) {
          const result = await apiFetch<{ items: OrganizerView[] }>('/organizers?limit=50');
          if (active) setOrganizers(result.items);
        } else if (active) setOrganizers([]);
        if (session.permissions.includes('events.read.internal')) {
          const result = await apiFetch<{ items: EventView[] }>('/events?limit=50');
          if (active) setEvents(result.items);
        } else if (active) setEvents([]);
      } catch (reason) {
        if (active) setError(errorMessage(reason));
      }
    };
    void load();
    return () => { active = false; };
  }, [session]);

  async function logout() {
    setBusy(true); setError(null);
    try {
      await apiFetch<void>('/auth/logout', { method: 'POST', body: {} });
      setSession(null); setOrganizers([]); setEvents([]); setAudit([]); setPublicEvent(null);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function refreshSession() {
    setBusy(true); setError(null);
    try { setSession(await apiFetch<SessionResponse>('/auth/session/refresh', { method: 'POST', body: {} })); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function findPublicEvent(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null); setPublicEvent(null);
    try { setPublicEvent(await apiFetch<PublicEventView>(`/public/events/${encodeURIComponent(slug)}`)); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function loadAudit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null);
    const query = new URLSearchParams({ limit: '50' });
    if (auditType) query.set('entityType', auditType);
    if (auditId) query.set('entityId', auditId);
    try { setAudit(await apiFetch<AuditView[]>(`/audit?${query.toString()}`)); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  const mfaPending = Boolean(session?.mfaRequired && !session.user.mfaVerified);
  const panelReady = Boolean(session && !mfaPending);

  if (loadingSession) {
    return <p className="card mp-login-loading">Verificando sessão…</p>;
  }

  if (!session) {
    return (
      <main className="mp-login-shell">
        <div className="mp-login-shell-inner">
          <p className="mp-eyebrow">Painel administrativo</p>
          <h1>Acesso à operação Master PlayX</h1>
          <p className="muted">Identidade, MFA e RBAC são verificados no servidor — nenhuma sessão é persistida pelo front.</p>
          {error && <div className="alert" role="alert">{error}</div>}
          <AdminLogin homologacaoMode={homologacaoMode} onSession={setSession} setError={setError} />
        </div>
      </main>
    );
  }

  return (
    <AdminShell
      title={session.user.fullName}
      subtitle={session.user.email}
      user={{ fullName: session.user.fullName, email: session.user.email, profileTypes: session.user.profileTypes }}
      onLogout={logout}
      onLogoutBusy={busy}
    >
      {error && <div className="alert" role="alert">{error}</div>}
      {session && (
        <>
          <section className="card mp-admin-session-card" aria-labelledby="session-title">
            <div className="section-heading">
              <div><h2 id="session-title">Sessão</h2><p>{session.user.email}</p></div>
              <div className="actions"><button disabled={busy} onClick={refreshSession}>Rotacionar sessão</button></div>
            </div>
            <PermissionBadges permissions={session.permissions} />
            {mfaPending && (
              <div className="mfa-box">
                <h3>Verificação MFA necessária</h3>
                <AdminLogin session={session} onSession={setSession} setError={setError} />
              </div>
            )}
          </section>

          {panelReady && session && <>
            <AdminDashboard session={session} />

            <AdminSection id="organizers" eyebrow="Organizadores" title="Organizadores no escopo" description="Apenas organizadores aprovados podem criar eventos; os demais ficam bloqueados na criação.">
              {organizers.length ? (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Organizador</th><th>Status</th><th>Versão</th></tr></thead>
                    <tbody>
                      {organizers.map((item) => (
                        <tr key={item.id}>
                          <td>{item.tradeName ?? item.legalName}{item.isFictitious && <span className="badge">homologação</span>}</td>
                          <td>{item.status}</td>
                          <td>{item.version}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="muted">Nenhum registro ou permissão de leitura.</p>}
            </AdminSection>

            <EventManager session={session} organizers={organizers} />

            {session.permissions.includes('coupons.read.internal') && (
              <CouponsPanel session={session} organizers={organizers} />
            )}
            <div id="marketing">
              <MarketingPanel session={session} events={events} />
            </div>

            <div id="finance">
              {session.permissions.includes('finance.settlements.read') && (
                <FinancePanel session={session} organizers={organizers} events={events} />
              )}
              <AdminFinancePanel session={session} organizers={organizers} />
            </div>

            <div id="crm">
              <OnboardingPanel session={session} />
              <LiveActivationPanel session={session} />
              <CrmPanel session={session} />
            </div>

            {session.permissions.includes('audit.read') && (
              <AdminSection id="audit" eyebrow="Conformidade" title="Trilha de auditoria" description="Leitores operacionais devem informar tipo e ID da entidade. O master pode deixar os filtros vazios.">
                <form onSubmit={loadAudit} className="form-grid inline">
                  <label>Tipo<input value={auditType} onChange={(e) => setAuditType(e.target.value)} /></label>
                  <label>ID da entidade<input placeholder="UUID (obrigatório para operador)" value={auditId} onChange={(e) => setAuditId(e.target.value)} /></label>
                  <button disabled={busy} type="submit">Carregar auditoria</button>
                </form>
                {audit.length > 0 && (
                  <ul className="audit-list">
                    {audit.map((item) => (
                      <li key={item.id}>
                        <strong>{item.action}</strong>
                        <span>{item.entityType} · {item.entityId ?? 'sem ID'}</span>
                        <small>{item.correlationId} · {new Date(item.createdAt).toLocaleString('pt-BR')}</small>
                      </li>
                    ))}
                  </ul>
                )}
              </AdminSection>
            )}

            <p className="muted">Painel administrativo da operação — criação de eventos, publicação, financeiro, CRM, KYC e auditoria. Compras, pedidos e ingressos do comprador ficam nas rotas públicas autenticadas separadas.</p>
          </>}

          {(!homologacaoMode || panelReady) && (
            <section className="card" aria-labelledby="public-title">
              <h2 id="public-title">Consultar evento publicado</h2>
              <form onSubmit={findPublicEvent} className="form-grid inline">
                <label>Slug<input required maxLength={120} pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="evento-homologacao" value={slug} onChange={(e) => setSlug(e.target.value)} /></label>
                <button disabled={busy} type="submit">{homologacaoMode ? 'Consultar evento' : 'Consultar sem sessão'}</button>
              </form>
              {publicEvent && <PublicEventCard event={publicEvent} />}
            </section>
          )}
        </>
      )}
    </AdminShell>
  );
}
