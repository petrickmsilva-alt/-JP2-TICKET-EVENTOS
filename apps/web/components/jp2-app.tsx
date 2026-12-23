'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError, apiFetch } from '../lib/api';
import { PermissionBadges, PublicEventCard, type PublicEventView } from './views';
import { CouponsPanel } from './coupons-panel';
import { MarketingPanel } from './marketing-panel';
import { FinancePanel } from './finance-panel';
import { AdminFinancePanel } from './admin-finance-panel';
import { OnboardingPanel } from './onboarding-panel';
import { LiveActivationPanel } from './live-activation-panel';
import { CrmPanel } from './crm/crm-panel';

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
  const [email, setEmail] = useState('master@masterplay.local');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [enrollment, setEnrollment] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slug, setSlug] = useState(homologacaoMode ? 'festival-masterplay-2027' : '');
  const [publicEvent, setPublicEvent] = useState<PublicEventView | null>(null);
  const [organizers, setOrganizers] = useState<OrganizerView[]>([]);
  const [events, setEvents] = useState<EventView[]>([]);
  const [audit, setAudit] = useState<AuditView[]>([]);
  const [auditType, setAuditType] = useState('event');
  const [auditId, setAuditId] = useState('');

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

  async function submitLogin(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null);
    try {
      const result = await apiFetch<SessionResponse>('/auth/login', { method: 'POST', body: { email, password } });
      setSession(result); setPassword(''); setMfaCode(''); setEnrollment(null);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function beginEnrollment() {
    setBusy(true); setError(null);
    try {
      const result = await apiFetch<{ provisioningUri: string }>('/auth/mfa/enroll', { method: 'POST', body: {} });
      setEnrollment(result.provisioningUri);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function confirmMfa(event: FormEvent, verifying: boolean) {
    event.preventDefault();
    setBusy(true); setError(null);
    try {
      const result = await apiFetch<SessionResponse>(verifying ? '/auth/mfa/verify' : '/auth/mfa/confirm', {
        method: 'POST', body: { code: mfaCode },
      });
      setSession(result); setMfaCode(''); setEnrollment(null);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function logout() {
    setBusy(true); setError(null);
    try {
      await apiFetch<void>('/auth/logout', { method: 'POST', body: {} });
      setSession(null); setOrganizers([]); setEvents([]); setAudit([]); setEnrollment(null);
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

  return (
    <main className="container">
      <nav className="actions" aria-label="Navegação"><Link href="/">Catálogo</Link><Link href="/organizador">Área do organizador</Link><Link href="/checkin">Check-in</Link><Link href="/ingressos">Meus ingressos</Link></nav>
      <header className="hero">
        <p className="eyebrow">JP2 BUSINESS HOLDINGS · MASTERPLAY · HOMOLOGAÇÃO</p>
        <h1>Operação centralizada, com controles verificáveis.</h1>
        <p>Identidade, MFA, RBAC, organizadores, documentos e eventos. Nenhuma venda ou aprovação jurídica real está habilitada.</p>
      </header>

      {error && <div className="alert" role="alert">{error}</div>}
      {loadingSession ? <p className="card">Verificando sessão…</p> : !session ? (
        <section className="card" aria-labelledby="login-title">
          <h2 id="login-title">Entrar</h2>
          <form onSubmit={submitLogin} className="form-grid">
            <label>E-mail<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
            <label>Senha<input type="password" autoComplete="current-password" required minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
            <button disabled={busy} type="submit">Entrar com cookie HttpOnly</button>
          </form>
          <p className="muted">{homologacaoMode
            ? 'Acesso privado por conta da homologação e MFA. A senha é fornecida pelo administrador da homologação e nunca é persistida pela web.'
            : 'Use somente as personas de desenvolvimento do seed local. A senha nunca é persistida pela web.'}</p>
        </section>
      ) : (
        <section className="card" aria-labelledby="session-title">
          <div className="section-heading">
            <div><h2 id="session-title">{session.user.fullName}</h2><p>{session.user.email}</p></div>
            <div className="actions"><button disabled={busy} onClick={refreshSession}>Rotacionar sessão</button><button disabled={busy} className="secondary" onClick={logout}>Sair</button></div>
          </div>
          <PermissionBadges permissions={session.permissions} />
          {mfaPending && <div className="mfa-box">
            <h3>Verificação MFA necessária</h3>
            {session.mfaEnrollmentRequired && !enrollment && <button disabled={busy} onClick={beginEnrollment}>Configurar TOTP</button>}
            {enrollment && <label>URI de provisionamento<textarea readOnly rows={3} value={enrollment} /></label>}
            {(!session.mfaEnrollmentRequired || enrollment) && <form onSubmit={(e) => confirmMfa(e, !enrollment)} className="form-grid">
              <label>Código de 6 dígitos<input inputMode="numeric" pattern="[0-9]{6}" required value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} /></label>
              <button disabled={busy} type="submit">{enrollment ? 'Confirmar configuração' : 'Verificar MFA'}</button>
            </form>}
          </div>}
        </section>
      )}

      {(!homologacaoMode || panelReady) && <section className="card" aria-labelledby="public-title">
        <h2 id="public-title">Consultar evento publicado</h2>
        <form onSubmit={findPublicEvent} className="form-grid inline">
          <label>Slug<input required maxLength={120} pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="evento-homologacao" value={slug} onChange={(e) => setSlug(e.target.value)} /></label>
          <button disabled={busy} type="submit">{homologacaoMode ? 'Consultar evento' : 'Consultar sem sessão'}</button>
        </form>
        {publicEvent && <PublicEventCard event={publicEvent} />}
      </section>}

      {panelReady && session && <>
        <section className="card" aria-labelledby="organizers-title">
          <h2 id="organizers-title">Organizadores no escopo</h2>
          {organizers.length ? <div className="table-wrap"><table><thead><tr><th>Organizador</th><th>Status</th><th>Versão</th></tr></thead><tbody>
            {organizers.map((item) => <tr key={item.id}><td>{item.tradeName ?? item.legalName}{item.isFictitious && <span className="badge">homologação</span>}</td><td>{item.status}</td><td>{item.version}</td></tr>)}
          </tbody></table></div> : <p className="muted">Nenhum registro ou permissão de leitura.</p>}
        </section>
        <section className="card" aria-labelledby="events-title">
          <h2 id="events-title">Eventos no escopo</h2>
          {events.length ? <div className="table-wrap"><table><thead><tr><th>Evento</th><th>Status</th><th>Revisão / versão</th></tr></thead><tbody>
            {events.map((item) => <tr key={item.id}><td>{item.title}<small>{item.slug}</small></td><td>{item.status}</td><td>{item.revision} / {item.version}</td></tr>)}
          </tbody></table></div> : <p className="muted">Nenhum registro ou permissão de leitura.</p>}
        </section>
        {session.permissions.includes('coupons.read.internal') && <CouponsPanel session={session} organizers={organizers} />}
        <MarketingPanel session={session} events={events} />
        {session.permissions.includes('finance.settlements.read') && <FinancePanel session={session} organizers={organizers} events={events} />}
        <AdminFinancePanel session={session} organizers={organizers} />
        <OnboardingPanel session={session} />
        <LiveActivationPanel session={session} />
        <CrmPanel session={session} />
        {session.permissions.includes('audit.read') && <section className="card" aria-labelledby="audit-title">
          <h2 id="audit-title">Trilha de auditoria</h2>
          <p className="muted">Leitores operacionais devem informar tipo e ID da entidade. O master pode deixar os filtros vazios.</p>
          <form onSubmit={loadAudit} className="form-grid inline">
            <label>Tipo<input value={auditType} onChange={(e) => setAuditType(e.target.value)} /></label>
            <label>ID da entidade<input placeholder="UUID (obrigatório para operador)" value={auditId} onChange={(e) => setAuditId(e.target.value)} /></label>
            <button disabled={busy} type="submit">Carregar auditoria</button>
          </form>
          {audit.length > 0 && <ul className="audit-list">{audit.map((item) => <li key={item.id}><strong>{item.action}</strong><span>{item.entityType} · {item.entityId ?? 'sem ID'}</span><small>{item.correlationId} · {new Date(item.createdAt).toLocaleString('pt-BR')}</small></li>)}</ul>}
        </section>}
        <p className="muted">Painel administrativo de leitura. Compras, pedidos e ingressos do comprador ficam nas rotas públicas autenticadas separadas.</p>
      </>}
    </main>
  );
}
