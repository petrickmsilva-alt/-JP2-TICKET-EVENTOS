'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError, apiFetch } from '../lib/api';
import { adminErrorMessage } from '../lib/admin-errors';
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
import { AdminShell, type AdminModule } from './admin-shell';
import { AdminSection } from './admin-section';
import { AdminLogin, PasswordChangePanel } from './admin-login';
import { INSTITUTIONAL_HEADER_IDENTITY } from '../lib/identity';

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
  return adminErrorMessage(error, 'Não foi possível concluir a operação.');
}

function PermissionNotice({ id, title, reason }: { id: string; title: string; reason: string }) {
  return (
    <section id={id} className="mp-admin-section mp-admin-denied" aria-labelledby={`${id}-denied-title`}>
      <p className="mp-eyebrow">Sem permissão</p>
      <h2 id={`${id}-denied-title`}>{title}</h2>
      <p className="muted">{reason}</p>
    </section>
  );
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
  const [activeId, setActiveId] = useState<string>('overview');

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
    if (!session || session.passwordChangeRequired || (session.mfaRequired && !session.user.mfaVerified)) return () => { active = false; };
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
      setActiveId('overview');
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

  const permissions = session?.permissions ?? [];
  const has = (permission: string) => permissions.includes(permission);

  const financeGranted = has('finance.settlements.read') || has('finance.read.internal')
    || has('finance.provider.manage') || has('finance.accounts.manage') || has('finance.payouts.manage');

  const modules = useMemo<AdminModule[]>(() => [
    { id: 'overview', label: 'Visão geral', href: '#overview', icon: '◉', group: 'Operação' },
    { id: 'organizers', label: 'Organizadores', href: '#organizers', icon: '◈', group: 'Operação', status: has('organizers.read') ? undefined : 'permission-denied' },
    { id: 'events', label: 'Eventos', href: '#events', icon: '▤', group: 'Operação', status: has('events.read.internal') ? undefined : 'permission-denied' },
    { id: 'coupons', label: 'Cupons', href: '#coupons', icon: '▢', group: 'Operação', status: has('coupons.read.internal') ? undefined : 'permission-denied' },
    { id: 'marketing', label: 'Marketing', href: '#marketing', icon: '★', group: 'Operação', status: has('marketing.campaigns.read') ? undefined : 'permission-denied' },
    { id: 'finance', label: 'Financeiro', href: '#finance', icon: '◇', group: 'Operação', status: financeGranted ? undefined : 'permission-denied' },
    { id: 'crm', label: 'CRM e onboarding', href: '#crm', icon: '▸', group: 'Operação' },
    { id: 'audit', label: 'Auditoria', href: '#audit', icon: '№', group: 'Governança', status: has('audit.read') ? undefined : 'permission-denied' },
    { id: 'security', label: 'Segurança', href: '#security', icon: '🛡', group: 'Governança' },
    { id: 'public', label: 'Consultar público', href: '#public', icon: '◔', group: 'Governança' },
    { id: 'reports', label: 'Relatórios', href: '#reports', icon: '▥', group: 'Roadmap', status: 'soon' },
    { id: 'notifications', label: 'Notificações', href: '#notifications', icon: '◐', group: 'Roadmap', status: 'soon' },
    { id: 'settings', label: 'Configurações', href: '#settings', icon: '⚙', group: 'Roadmap', status: 'soon' },
    { id: 'support', label: 'Suporte', href: '#support', icon: '?', group: 'Roadmap', status: 'soon' },
  ], [session]);

  const soonModules = useMemo(() => modules.filter((module) => module.status === 'soon'), [modules]);
  const passwordPending = Boolean(session?.passwordChangeRequired);
  const mfaPending = Boolean(session?.mfaRequired && !session.user.mfaVerified);
  const panelReady = Boolean(session && !passwordPending && !mfaPending);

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
          <AdminLogin homologacaoMode={homologacaoMode} onSession={setSession} setError={setError} />
        </div>
      </main>
    );
  }

  return (
    <AdminShell
      title={INSTITUTIONAL_HEADER_IDENTITY.title}
      subtitle={INSTITUTIONAL_HEADER_IDENTITY.email}
      user={{ fullName: INSTITUTIONAL_HEADER_IDENTITY.title, email: INSTITUTIONAL_HEADER_IDENTITY.email, profileTypes: session.user.profileTypes }}
      onLogout={logout}
      onLogoutBusy={busy}
      modules={modules}
      activeId={activeId}
      onNavigate={setActiveId}
    >
      {error && <div className="mp-alert" role="alert">{error}</div>}
      <section id="security" className="mp-admin-session-card" aria-labelledby="session-title">
        <div className="mp-admin-section-head">
          <div>
            <p className="mp-eyebrow">Governança</p>
            <h2 id="session-title">Segurança e sessão</h2>
          </div>
          <div className="actions">
            <button type="button" disabled={busy} onClick={refreshSession} className="mp-admin-logout">Rotacionar sessão</button>
          </div>
        </div>
        <p className="mp-security-session-user">Sessão iniciada por <strong>{session.user.fullName}</strong> ({session.user.email})</p>
        <div className="mp-security-grid">
          <div className="mp-security-item">
            <span className="mp-security-key">Perfis</span>
            <span className="mp-security-val">{session.user.profileTypes.join(' · ')}</span>
          </div>
          <div className="mp-security-item">
            <span className="mp-security-key">MFA / TOTP</span>
            <span className="mp-security-val">
              {session.user.mfaEnabled ? 'Ativado' : 'Não configurado'}
              {' · '}
              {session.user.mfaVerified ? 'verificado nesta sessão' : 'não verificado nesta sessão'}
            </span>
          </div>
          <div className="mp-security-item">
            <span className="mp-security-key">Expira em</span>
            <span className="mp-security-val">{new Date(session.expiresAt).toLocaleString('pt-BR')}</span>
          </div>
          <div className="mp-security-item">
            <span className="mp-security-key">Troca de senha</span>
            <span className="mp-security-val">{session.passwordChangeRequired ? 'pendente — obrigatória' : 'não exigida'}</span>
          </div>
        </div>
        <PermissionBadges permissions={session.permissions} />
      </section>
      {passwordPending && (
        <div className="mp-mfa-box">
          <PasswordChangePanel
            setError={setError}
            onComplete={() => setSession(null)}
          />
        </div>
      )}
      {!passwordPending && mfaPending && (
        <div className="mp-mfa-box">
          <h3>Verificação MFA necessária</h3>
          <AdminLogin session={session} onSession={setSession} setError={setError} />
        </div>
      )}

      {panelReady && session && (
        <>
          <div id="overview">
            <AdminDashboard session={session} />
          </div>

          {has('organizers.read') ? (
            <section id="organizers" className="mp-admin-section" aria-labelledby="organizers-title">
              <div className="mp-admin-section-head">
                <div>
                  <p className="mp-eyebrow">Organizadores</p>
                  <h2 id="organizers-title">Organizadores no escopo</h2>
                  <p className="muted mp-admin-section-desc">Apenas organizadores aprovados podem criar eventos; os demais ficam bloqueados na criação.</p>
                </div>
              </div>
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
              ) : <p className="muted">Nenhum registro no seu escopo.</p>}
            </section>
          ) : (
            <PermissionNotice id="organizers" title="Organizadores" reason="Você não tem a permissão organizers.read — o servidor recusa a leitura desta lista." />
          )}

          {has('events.read.internal') ? (
            <EventManager session={session} organizers={organizers} />
          ) : (
            <PermissionNotice id="events" title="Eventos" reason="Você não tem a permissão events.read.internal — nenhum evento é exibido sem ela." />
          )}

          {has('coupons.read.internal') ? (
            <div id="coupons">
              <CouponsPanel session={session} organizers={organizers} />
            </div>
          ) : (
            <PermissionNotice id="coupons" title="Cupons" reason="Você não tem a permissão coupons.read.internal — cupons não são exibidos sem ela." />
          )}

          <div id="marketing">
            <MarketingPanel session={session} events={events} />
          </div>

          {financeGranted ? (
            <div id="finance">
              {has('finance.settlements.read') && <FinancePanel session={session} organizers={organizers} events={events} />}
              <AdminFinancePanel session={session} organizers={organizers} />
            </div>
          ) : (
            <PermissionNotice id="finance" title="Financeiro" reason="Você não tem permissão de leitura financeira — as telas de repasse, PSP e conciliação ficam bloqueadas." />
          )}

          <div id="crm">
            <OnboardingPanel session={session} />
            <LiveActivationPanel session={session} />
            <CrmPanel session={session} />
          </div>

          {has('audit.read') ? (
            <AdminSection id="audit" eyebrow="Conformidade" title="Trilha de auditoria" description="Leitores operacionais devem informar tipo e ID da entidade. O master pode deixar os filtros vazios.">
              <form onSubmit={loadAudit} className="mp-form-grid">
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
          ) : (
            <PermissionNotice id="audit" title="Auditoria" reason="Você não tem a permissão audit.read — a trilha de auditoria exige leitura explícita." />
          )}

          <section id="public" className="mp-admin-section" aria-labelledby="public-title">
            <p className="mp-eyebrow">Transparência</p>
            <h2 id="public-title">Consultar evento publicado</h2>
            <p className="muted mp-admin-section-desc">O evento público renderizado com as mesmas fontes de dados do catálogo — nunca uma cópia inventada.</p>
            <form onSubmit={findPublicEvent} className="mp-form-grid">
              <label>Slug<input required maxLength={120} pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="evento-homologacao" value={slug} onChange={(e) => setSlug(e.target.value)} /></label>
              <button disabled={busy} type="submit">{homologacaoMode ? 'Consultar evento' : 'Consultar sem sessão'}</button>
            </form>
            {publicEvent && <PublicEventCard event={publicEvent} />}
          </section>

          {soonModules.length > 0 && (
            <section className="mp-admin-section mp-soon-section" aria-labelledby="mp-soon-title">
              <div className="mp-admin-section-head">
                <div>
                  <p className="mp-eyebrow">Roadmap</p>
                  <h2 id="mp-soon-title">Outras áreas</h2>
                  <p className="muted mp-admin-section-desc">Estas áreas ainda não têm backend ou interface nesta versão — nenhuma delas é exibida como funcional.</p>
                </div>
              </div>
              <div className="mp-soon-grid">
                {soonModules.map((module) => (
                  <article key={module.id} className="mp-soon-card" aria-disabled="true">
                    <span className="mp-soon-icon" aria-hidden="true">{module.icon}</span>
                    <h3>{module.label}</h3>
                    <span className="badge">Em breve</span>
                  </article>
                ))}
              </div>
            </section>
          )}

          <p className="mp-admin-footnote">Painel administrativo da operação — criação de eventos, publicação, financeiro, CRM, KYC e auditoria. Compras, pedidos e ingressos do comprador ficam nas rotas públicas autenticadas separadas.</p>
        </>
      )}
    </AdminShell>
  );
}
