'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useAdminData } from '../admin-context';
import { PageHeader } from '../page-header';
import { PageEmpty, PageError, PageLoading, PagePermission, PageNotice } from '../page-states';
import { apiFetch, ApiError } from '../../../lib/api';
import { adminErrorMessage } from '../../../lib/admin-errors';

/**
 * Team management — invite sócios with an explicit per-user permission profile
 * composed from the real RBAC catalog.
 *
 * The Director only: the Diretor keeps MASTER_ADMIN and grants sócios explicit,
 * non-master profiles. The plaintext invite token is returned once at creation
 * time and is never re-rendered — it must be delivered out-of-band.
 */

const PROFILES = [
  { code: 'OPERACIONAL', label: 'Administrador operacional' },
  { code: 'FINANCEIRO', label: 'Financeiro' },
  { code: 'EVENTOS', label: 'Eventos' },
  { code: 'ORGANIZADORES', label: 'Organizadores' },
  { code: 'MARKETING_CRM', label: 'Marketing e CRM' },
  { code: 'CONSULTA', label: 'Consulta' },
] as const;

interface TeamInvite {
  id: string;
  email: string;
  profile: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
}

interface TeamMember {
  id: string;
  email: string;
  fullName: string;
  status: string;
  profile: string | null;
  roleCode: string;
  grantedAt: string;
  mfaEnabled: boolean;
  lastLoginAt: string | null;
}

interface SuspendedMember {
  id: string;
  email: string;
  fullName: string;
  status: string;
}

const STATUS_LABEL: Record<string, string> = {
  PENDING: 'Pendente', ACCEPTED: 'Aceito', REVOKED: 'Revogado', EXPIRED: 'Expirado',
};

function errorMessage(reason: unknown): string {
  const base = adminErrorMessage(reason);
  // The API may be serving an older image (e.g. deployed before the team
  // module landed). A 404 is the signature of that mismatch — say so plainly.
  if (reason instanceof ApiError && reason.problem.code === 'NOT_FOUND') {
    return `${base} A API respondeu 404 — o deploy da API de homologação pode não refletir a publicação da main (PR #17). Verifique o deploy da API e tente novamente.`;
  }
  return base;
}

export function TeamPage() {
  const { session } = useAdminData();
  const isDirector = session.user.profileTypes.includes('MASTER_ADMIN');

  const [tab, setTab] = useState<'invites' | 'members'>('invites');
  const [invites, setInvites] = useState<TeamInvite[]>([]);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [suspendedMembers, setSuspendedMembers] = useState<SuspendedMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invitesError, setInvitesError] = useState<string | null>(null);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [suspendedError, setSuspendedError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // invite form
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteProfile, setInviteProfile] = useState<string>('CONSULTA');
  const [latestToken, setLatestToken] = useState<{ token: string; email: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [reasonByMember, setReasonByMember] = useState<Record<string, string>>({});
  // Unsaved profile drafts — a select value is never trusted until the
  // backend persists the change; the persisted member.profile is the baseline.
  const [profileDrafts, setProfileDrafts] = useState<Record<string, string>>({});
  // Sensitive actions require a confirmation step before executing.
  const [pendingConfirm, setPendingConfirm] = useState<{ memberId: string; action: 'suspend' | 'revoke' | 'restore' } | null>(null);

  function reasonFor(memberId: string): string {
    return reasonByMember[memberId] ?? '';
  }

  function setReasonFor(memberId: string, value: string) {
    setReasonByMember((current) => ({ ...current, [memberId]: value }));
  }

  function profileSelectValue(member: TeamMember): string {
    return profileDrafts[member.id] ?? member.profile ?? 'CONSULTA';
  }

  function draftProfile(member: TeamMember, value: string) {
    setProfileDrafts((current) => ({ ...current, [member.id]: value }));
  }

  function clearProfileDraft(memberId: string) {
    setProfileDrafts((current) => {
      if (!(memberId in current)) return current;
      const next = { ...current };
      delete next[memberId];
      return next;
    });
  }

  const load = useCallback(async () => {
    if (!isDirector) { setLoading(false); return; }
    setLoading(true);
    setInvitesError(null);
    setMembersError(null);
    setSuspendedError(null);
    await Promise.all([
      apiFetch<{ items: TeamInvite[] }>('/team/invites?limit=50')
        .then((result) => { setInvites(result.items); setInvitesError(null); })
        .catch((reason: unknown) => setInvitesError(errorMessage(reason))),
      apiFetch<{ items: TeamMember[] }>('/team/members')
        .then((result) => { setMembers(result.items); setMembersError(null); })
        .catch((reason: unknown) => setMembersError(errorMessage(reason))),
      apiFetch<{ items: SuspendedMember[] }>('/team/members/suspended')
        .then((result) => { setSuspendedMembers(result.items); setSuspendedError(null); })
        .catch((reason: unknown) => setSuspendedError(errorMessage(reason))),
    ]);
    setLoading(false);
    setLoaded(true);
  }, [isDirector]);

  useEffect(() => { void load(); }, [load]);

  const profileName = useMemo(() => {
    const map = new Map(PROFILES.map((p) => [p.code, p.label] as const));
    return (code: string | null) => (code ? (map.get(code as (typeof PROFILES)[number]['code']) ?? code) : '—');
  }, []);

  async function invite(event: FormEvent) {
    event.preventDefault();
    setError(null); setNotice(null); setLatestToken(null);
    if (!inviteEmail.trim()) { setError('Informe o e-mail do sócio.'); return; }
    setBusy('invite');
    try {
      const body = await apiFetch<{ invite: TeamInvite; token: string }>('/team/invites', {
        method: 'POST',
        body: { email: inviteEmail.trim(), profile: inviteProfile },
      });
      setLatestToken({ token: body.token, email: inviteEmail.trim() });
      setNotice('Convite criado. O token é exibido UMA vez — entregue ao sócio por canal fora do sistema (handover, chamada a dever, etc.). Ele não é registrado nem salvo.');
      setInviteEmail('');
      setInviteProfile('CONSULTA');
      await load();
    } catch (reason: unknown) {
      setError(errorMessage(reason));
    } finally {
      setBusy(null);
    }
  }

  async function revokeInvite(invite: TeamInvite) {
    setError(null); setNotice(null); setBusy(invite.id);
    try {
      await apiFetch(`/team/invites/${encodeURIComponent(invite.id)}/revoke`, { method: 'POST', body: {} });
      setNotice(`Convite de ${invite.email} revogado.`);
      await load();
    } catch (reason: unknown) {
      setError(errorMessage(reason));
    } finally {
      setBusy(null);
    }
  }

  async function memberAction(memberId: string, action: 'suspend' | 'revoke' | 'restore', payload?: unknown) {
    setError(null); setNotice(null); setBusy(memberId);
    setPendingConfirm(null);
    try {
      const verb = action === 'revoke' ? 'acesso revogado' : action === 'restore' ? 'acesso restaurado' : 'suspenso';
      if (action === 'restore') {
        await apiFetch(`/team/members/${encodeURIComponent(memberId)}/restore`, { method: 'POST', body: {} });
      } else {
        await apiFetch(`/team/members/${encodeURIComponent(memberId)}/${action}`, {
          method: 'POST', body: payload,
        });
      }
      setNotice(`${action === 'restore' ? 'Membro restaurado' : `Membro ${verb}`}.`);
      await load();
    } catch (reason: unknown) {
      setError(errorMessage(reason));
    } finally {
      setBusy(null);
    }
  }

  function renderSensitiveActionButton(memberId: string, action: 'suspend' | 'revoke' | 'restore', label: string, className: string, reasonRequired: boolean, payloadBuilder?: () => unknown) {
    const confirmed = pendingConfirm?.memberId === memberId && pendingConfirm.action === action;
    if (confirmed) {
      return (
        <div className="mp-team-confirm" role="group" aria-label={`Confirmar ${label}`}>
          <button
            type="button"
            className="secondary destructive"
            disabled={busy === memberId}
            onClick={() => void memberAction(memberId, action, payloadBuilder?.())}
          >
            Confirmar {label}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy === memberId}
            onClick={() => setPendingConfirm(null)}
          >
            Cancelar
          </button>
        </div>
      );
    }
    const reasonOk = !reasonRequired || reasonFor(memberId).trim().length >= 3;
    return (
      <button
        type="button"
        className={className}
        disabled={busy === memberId || !reasonOk}
        onClick={() => setPendingConfirm({ memberId, action })}
      >
        {busy === memberId ? 'Processando…' : label}
      </button>
    );
  }

  async function copyToken() {
    if (!latestToken) return;
    try {
      await navigator.clipboard.writeText(latestToken.token);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable — the operator scrolls and copies manually.
      setCopied(false);
    }
  }

  async function changeProfile(member: TeamMember, profile: string) {
    setError(null); setNotice(null); setBusy(member.id);
    try {
      const result = await apiFetch<{ id: string; profile: string }>(`/team/members/${encodeURIComponent(member.id)}/profile`, {
        method: 'POST', body: { profile },
      });
      // Reflect the profile effectively persisted — never the optimistic draft.
      const persisted = result.profile ?? profile;
      setMembers((current) => current.map((item) => (item.id === member.id ? { ...item, profile: persisted } : item)));
      clearProfileDraft(member.id);
      setNotice(`Perfil de ${member.email} alterado para ${profileName(persisted)}.`);
      await load();
    } catch (reason: unknown) {
      // Restore the persisted value — the select must never show a profile
      // the backend did not persist. The operator always sees the localized
      // message, with the technical detail appended when the backend gave one.
      clearProfileDraft(member.id);
      const fallback = 'Não foi possível alterar o perfil — o valor anterior foi mantido.';
      setError(reason instanceof ApiError
        ? `${fallback} ${adminErrorMessage(reason, '')}`.trim()
        : fallback);
    } finally {
      setBusy(null);
    }
  }

  if (!isDirector) {
    return (
      <>
        <PageHeader eyebrow="Governança" title="Equipe" description="Convites, permissões e histórico dos sócios da operação." />
        <PagePermission
          title="Equipe"
          reason="A gestão de equipe é exclusiva do Diretor (MASTER_ADMIN). Você não possui permissões de equipe — nenhum convite ou ajuste é exibido."
        />
      </>
    );
  }

  if (loading && !loaded) {
    return (
      <>
        <PageHeader eyebrow="Governança" title="Equipe" description="Convites, permissões e histórico dos sócios da operação." />
        <PageLoading label="Carregando a equipe…" />
      </>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="Governança"
        title="Equipe"
        description="Convites e permissões dos sócios da operação. Cada sócio recebe um perfil explícito composto do catálogo de permissões — nunca o escopo master."
      />

      <div className="mp-team-tabs" role="tablist" aria-label="Seções da equipe">
        <button type="button" role="tab" aria-selected={tab === 'invites'} aria-controls="team-invites" className={tab === 'invites' ? 'is-active' : ''} onClick={() => setTab('invites')}>Convites</button>
        <button type="button" role="tab" aria-selected={tab === 'members'} aria-controls="team-members" className={tab === 'members' ? 'is-active' : ''} onClick={() => setTab('members')}>Sócios atuais</button>
      </div>

      {error && <PageError message={error} onRetry={() => void load()} />}
      {notice && <PageNotice>{notice}</PageNotice>}

      {latestToken && (
        <section className="mp-team-token" aria-labelledby="team-token-title">
          <p className="mp-eyebrow">Token de convite — exibido uma vez</p>
          <h3 id="team-token-title">Convite para {latestToken.email}</h3>
          <p className="muted">
            Copie o token agora — ele <strong>não será exibido novamente</strong>. O sócio usa este token único, com prazo de validade, para
            definir sua própria senha e MFA. O token não é registrado, gravado em log ou e-mailed por este sistema.
          </p>
          <code className="mp-team-token-value">{latestToken.token}</code>
          <div className="actions">
            <button type="button" className="secondary" onClick={() => void copyToken()}>
              {copied ? 'Copiado ✓' : 'Copiar token'}
            </button>
            <button type="button" className="secondary" onClick={() => { setLatestToken(null); setCopied(false); }}>Entendi, ocultar token</button>
          </div>
        </section>
      )}

      {tab === 'invites' && (
        <section id="team-invites" role="tabpanel" aria-labelledby="team-invites" className="mp-admin-section">
          <form onSubmit={invite} className="mp-team-create" aria-label="Criar convite">
            <div className="mp-form-grid">
              <label>E-mail do sócio
                <input type="email" required maxLength={254} value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="nome@empresa.com" />
              </label>
              <label>Perfil — composto do catálogo de permissões
                <select value={inviteProfile} onChange={(e) => setInviteProfile(e.target.value)}>
                  {PROFILES.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
                </select>
              </label>
              <button type="submit" disabled={busy === 'invite'}>{busy === 'invite' ? 'Criando…' : 'Gerar convite'}</button>
            </div>
            <p className="muted">
              O convite é <strong>único</strong> e expira em 7 dias. Se um convite estiver pendente para o mesmo e-mail, crie outro só depois de revogá-lo.
              O Diretor nunca envia nem conhece os tokens depois da criação.
            </p>
          </form>

          {invitesError ? (
            <PageError message={invitesError} onRetry={() => void load()} />
          ) : loaded && invites.length === 0 ? (
            <PageEmpty title="Nenhum convite criado" description="Crie o primeiro convite para um sócio receber permissões explicitamente." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>E-mail</th><th>Perfil</th><th>Status</th><th>Expira em</th><th>Criado em</th><th aria-label="Ações" /></tr></thead>
                <tbody>
                  {invites.map((invite) => (
                    <tr key={invite.id}>
                      <td><strong>{invite.email}</strong></td>
                      <td>{profileName(invite.profile)}</td>
                      <td><span className={`badge${invite.status === 'PENDING' ? ' warning' : ''}`}>{STATUS_LABEL[invite.status] ?? invite.status}</span></td>
                      <td>{new Date(invite.expiresAt).toLocaleString('pt-BR')}</td>
                      <td>{new Date(invite.createdAt).toLocaleString('pt-BR')}</td>
                      <td>
                        {invite.status === 'PENDING' && (
                          <button type="button" className="secondary destructive" disabled={busy === invite.id} onClick={() => void revokeInvite(invite)}>
                            {busy === invite.id ? 'Revogando…' : 'Revogar convite'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {tab === 'members' && (
        <section id="team-members" role="tabpanel" aria-labelledby="team-members" className="mp-admin-section">
          <p className="muted">Sócios ativos com acesso de equipe. Suspender bloqueia login e sessões; revogar acesso remove o perfil da equipe.</p>
          {membersError ? (
            <PageError message={membersError} onRetry={() => void load()} />
          ) : loaded && members.length === 0 ? (
            <PageEmpty title="Nenhum sócio ativo" description="Quando um convite é aceito, o sócio aparece aqui com o perfil explícito." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Sócio</th><th>Perfil</th><th>MFA</th><th>Último acesso</th><th aria-label="Ações" /></tr></thead>
                <tbody>
                  {members.map((member) => (
                    <tr key={member.id}>
                      <td><strong>{member.fullName}</strong><small>{member.email}</small></td>
                      <td>
                        {profileName(member.profile)}
                        <small className="mp-team-role">{member.roleCode}</small>
                        {member.status === 'ACTIVE' && member.profile !== null && (
                          <select
                            className="mp-team-profile-switch"
                            value={profileSelectValue(member)}
                            aria-label={`Alterar perfil de ${member.email}`}
                            onChange={(e) => {
                              const next = e.target.value;
                              draftProfile(member, next);
                              void changeProfile(member, next);
                            }}
                            disabled={busy === member.id}
                          >
                            {PROFILES.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
                          </select>
                        )}
                        {member.status !== 'ACTIVE' && <small className="muted">Perfil congelado — sócio suspenso</small>}
                      </td>
                      <td>{member.mfaEnabled ? 'Ativado' : 'Não ativado'}</td>
                      <td>{member.lastLoginAt ? new Date(member.lastLoginAt).toLocaleString('pt-BR') : 'nunca'}</td>
                      <td>
                        <div className="mp-team-member-actions">
                          <input
                            type="text"
                            className="mp-team-reason"
                            value={reasonFor(member.id)}
                            onChange={(e) => setReasonFor(member.id, e.target.value)}
                            maxLength={500}
                            placeholder="Motivo (mín. 3)"
                            aria-label={`Motivo da ação sobre ${member.email}`}
                          />
                          {renderSensitiveActionButton(
                            member.id, 'suspend', 'Suspender', 'secondary', true,
                            () => ({ reason: reasonFor(member.id).trim() }),
                          )}
                          {renderSensitiveActionButton(
                            member.id, 'revoke', 'Revogar acesso', 'secondary destructive', true,
                            () => ({ reason: reasonFor(member.id).trim() }),
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {suspendedError ? (
            <PageError message={suspendedError} onRetry={() => void load()} />
          ) : suspendedMembers.length > 0 ? (
            <div className="mp-team-suspended" aria-label="Sócios suspensos">
              <h3>Sócios suspensos</h3>
              <p className="muted">Acesso bloqueado. Restaurar rehabilita o sócio; revogar acesso remove o perfil da equipe.</p>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Sócio</th><th aria-label="Ações" /></tr></thead>
                  <tbody>
                    {suspendedMembers.map((member) => (
                      <tr key={member.id}>
                        <td><strong>{member.fullName}</strong><small>{member.email}</small></td>
                        <td>
                          <div className="mp-team-member-actions">
                            <input
                              type="text"
                              className="mp-team-reason"
                              value={reasonFor(member.id)}
                              onChange={(e) => setReasonFor(member.id, e.target.value)}
                              maxLength={500}
                              placeholder="Motivo (mín. 3)"
                              aria-label={`Motivo da ação sobre ${member.email}`}
                            />
                            {renderSensitiveActionButton(
                              member.id, 'restore', 'Restaurar', 'secondary', false,
                            )}
                            {renderSensitiveActionButton(
                              member.id, 'revoke', 'Revogar acesso', 'secondary destructive', true,
                              () => ({ reason: reasonFor(member.id).trim() }),
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </section>
      )}
    </>
  );
}
