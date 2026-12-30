'use client';

import Link from 'next/link';
import { useAdminData } from '../admin-context';
import { PageHeader } from '../page-header';
import { permissionCatalog } from '../../../lib/permission-catalog';

/**
 * Segurança e governança — personal identity, profile & scope, auth/MFA,
 * session & devices, activity and RBAC permissions by functional domain.
 *
 * Everything on this page is derived from the real session (never invented) —
 * anything the server does not report is stated honestly as absent instead of
 * being promised. The permission catalog is the server-generated truth.
 */

const RBAC_DOMAINS: ReadonlyArray<{ id: string; label: string; prefixes: readonly string[] }> = [
  { id: 'administracao', label: 'Administração', prefixes: ['authorization', 'catalog', 'settings', 'reports'] },
  { id: 'equipe', label: 'Equipe', prefixes: ['identity.users'] },
  { id: 'auditoria', label: 'Auditoria', prefixes: ['audit'] },
  { id: 'organizadores', label: 'Organizadores', prefixes: ['organizers', 'documents', 'kyc'] },
  { id: 'eventos', label: 'Eventos', prefixes: ['events'] },
  { id: 'marketing-crm', label: 'Marketing e CRM', prefixes: ['marketing', 'crm'] },
  { id: 'financeiro', label: 'Financeiro', prefixes: ['finance', 'refunds'] },
  { id: 'pagamentos', label: 'Pagamentos', prefixes: ['payments', 'orders'] },
  { id: 'suporte', label: 'Suporte e tickets', prefixes: ['support', 'tickets'] },
  { id: 'cupons', label: 'Cupons', prefixes: ['coupons'] },
  { id: 'sessao', label: 'Identidade e sessão', prefixes: ['identity.session', 'identity.profile'] },
  { id: 'checkin', label: 'Check-in', prefixes: ['checkin'] },
  { id: 'privacidade', label: 'Privacidade', prefixes: ['privacy'] },
];

const MAX_KEY_PERMISSIONS = 8;

function matches(code: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => code.startsWith(prefix));
}

function profileChips(types: readonly string[]) {
  return types.map((t) => (
    <span className="mp-security-chip is-admin" key={t}>{t}</span>
  ));
}

export function SecurityPage() {
  const { session, refreshSession, busy } = useAdminData();

  const effective = new Set(session.permissions);
  const effectives = session.permissions.length;
  const catalogSize = permissionCatalog.length;

  const byDomain = RBAC_DOMAINS.map((domain) => {
    const entries = permissionCatalog.filter((entry) => matches(entry.code, domain.prefixes));
    const effectiveCount = entries.filter((entry) => effective.has(entry.code)).length;
    return { ...domain, entries, effectiveCount };
  }).filter((domain) => domain.entries.length > 0);

  const domainsWithEffective = byDomain.filter((domain) => domain.effectiveCount > 0);
  const scopes = [...new Set(session.roles.map((role) => role.scope))];
  const keyPermissions = session.permissions.slice(0, MAX_KEY_PERMISSIONS);
  const remaining = session.permissions.length - keyPermissions.length;

  const scopeLabel = scopes.includes('GLOBAL') && !scopes.includes('ORGANIZER')
    ? 'Escopo global'
    : scopes.includes('ORGANIZER') && !scopes.includes('GLOBAL')
      ? 'Escopo por organizador'
      : 'Escopo misto';

  const isMaster = session.user.profileTypes.includes('MASTER_ADMIN');

  return (
    <>
      <PageHeader
        eyebrow="Governança"
        title="Segurança e governança"
        description="Identidade do operador, escopo de acesso, autenticação, sessão e permissões RBAC — tudo derivado da sessão real."
      />

      <section className="mp-admin-session-card" aria-labelledby="identity-title">
        <div className="mp-eyebrow">Identidade administrativa</div>
        <h2 id="identity-title">{session.user.fullName}</h2>
        <p className="mp-security-identity-email">{session.user.email}</p>
        <div className="mp-security-chips" aria-label="Perfis administrativos">
          {profileChips(session.user.profileTypes)}
        </div>
        <p className="mp-security-identity-note">
          JP2 BUSINESS Holdings · Master PlayX — acesso administrativo centralizado, controlado por sessão.
        </p>
      </section>

      <section className="mp-admin-section" aria-labelledby="profile-title">
        <div className="mp-admin-section-head">
          <div>
            <p className="mp-eyebrow">Perfil e escopo</p>
            <h2 id="profile-title">Escopo de acesso</h2>
          </div>
        </div>
        {isMaster && (
          <p className="mp-security-scope-banner">
            <strong>MASTER_ADMIN</strong> — perfil global do Diretor, com controle integral da operação.
          </p>
        )}
        <div className="mp-security-grid mp-security-grid--compact">
          <div className="mp-security-item">
            <span className="mp-security-key">Perfis</span>
            <span className="mp-security-val">{session.user.profileTypes.join(' · ')}</span>
          </div>
          <div className="mp-security-item">
            <span className="mp-security-key">Escopo</span>
            <span className="mp-security-val">{scopeLabel}</span>
          </div>
          <div className="mp-security-item">
            <span className="mp-security-key">Papéis</span>
            <span className="mp-security-val">
              {session.roles.length > 0 ? session.roles.map((role) => role.code).join(' · ') : '—'}
            </span>
          </div>
          <div className="mp-security-item">
            <span className="mp-security-key">Permissões efetivas</span>
            <span className="mp-security-val">{effectives} de {catalogSize} no catálogo</span>
          </div>
        </div>
        {keyPermissions.length > 0 && (
          <div className="mp-security-effective" aria-label="Principais permissões efetivas">
            {keyPermissions.map((permission) => (
              <span className="mp-security-chip" key={permission}>{permission}</span>
            ))}
            {remaining > 0 && <span className="mp-security-chip is-more">+{remaining} outras</span>}
          </div>
        )}
        <p className="muted" style={{ marginBottom: 0 }}>
          Todas as permissões efetivas no item 6 desta página.
        </p>
      </section>

      <section className="mp-admin-section" aria-labelledby="auth-title">
        <div className="mp-admin-section-head">
          <div>
            <p className="mp-eyebrow">Autenticação</p>
            <h2 id="auth-title">Autenticação e MFA</h2>
          </div>
        </div>
        <div className="mp-security-grid">
          <div className="mp-security-item">
            <span className="mp-security-key">MFA / TOTP</span>
            <span className="mp-security-val">{session.user.mfaEnabled ? 'Ativado' : 'Não configurado'}</span>
          </div>
          <div className="mp-security-item">
            <span className="mp-security-key">Verificado nesta sessão</span>
            <span className="mp-security-val">{session.user.mfaVerified ? 'Sim' : 'Não'}</span>
          </div>
          <div className="mp-security-item">
            <span className="mp-security-key">MFA exigido pelo servidor</span>
            <span className="mp-security-val">{session.mfaRequired ? 'Sim' : 'Não'}</span>
          </div>
          <div className="mp-security-item">
            <span className="mp-security-key">Troca de senha</span>
            <span className="mp-security-val">{session.passwordChangeRequired ? 'pendente — obrigatória' : 'não exigida'}</span>
          </div>
        </div>
        {session.mfaEnrollmentRequired && (
          <p className="mp-security-warning">MFA enrollment pendente — o servidor exige a configuração antes do acesso.</p>
        )}
      </section>

      <section className="mp-admin-section" aria-labelledby="session-title">
        <div className="mp-admin-section-head">
          <div>
            <p className="mp-eyebrow">Sessão</p>
            <h2 id="session-title">Sessões e dispositivos</h2>
          </div>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => void refreshSession()} className="mp-button-secondary">
              {busy ? 'Rotacionando…' : 'Rotacionar sessão'}
            </button>
          </div>
        </div>
        <div className="mp-security-grid">
          <div className="mp-security-item">
            <span className="mp-security-key">Expira em</span>
            <span className="mp-security-val">{new Date(session.expiresAt).toLocaleString('pt-BR')}</span>
          </div>
          <div className="mp-security-item">
            <span className="mp-security-key">Rotacionar</span>
            <span className="mp-security-val">Troca o token atual por um novo — a sessão anterior deixa de valer.</span>
          </div>
        </div>
        <p className="muted" style={{ marginBottom: 0 }}>
          Dispositivos não são registrados nesta implantação — o controle é por sessão, não por dispositivo.
        </p>
      </section>

      <section className="mp-admin-section" aria-labelledby="activity-title">
        <div className="mp-admin-section-head">
          <div>
            <p className="mp-eyebrow">Atividade</p>
            <h2 id="activity-title">Atividade e segurança</h2>
          </div>
        </div>
        <p className="muted mp-admin-section-desc" style={{ margin: 0 }}>
          Sessão, MFA, concessões e alterações administrativas geram trilha imutável de auditoria — a leitura fica reservada à auditoria.
        </p>
        <div className="actions">
          <Link href="/admin/audit" className="mp-button-secondary">Abrir trilha de auditoria</Link>
        </div>
      </section>

      <section className="mp-admin-section" aria-labelledby="rbac-title">
        <div className="mp-admin-section-head">
          <div>
            <p className="mp-eyebrow">RBAC</p>
            <h2 id="rbac-title">Permissões RBAC por domínio</h2>
          </div>
        </div>
        <p className="muted mp-admin-section-desc" style={{ margin: 0 }}>
          As {catalogSize} ações do catálogo RBAC (gerado a partir de RBAC_MATRIX.md), agrupadas por domínio funcional — {effectives} efetivas nesta sessão.
        </p>
        <div className="mp-rbac-summary">
          {domainsWithEffective.map((domain) => (
            <span className="mp-security-chip" key={domain.id}>{domain.label}: {domain.effectiveCount}</span>
          ))}
        </div>
        <div className="mp-rbac-domains">
          {byDomain.map((domain) => (
            <details key={domain.id} className="mp-rbac-domain">
              <summary>
                <span className="mp-rbac-domain-label">{domain.label}</span>
                <span className="mp-rbac-domain-count">
                  {domain.entries.length} ações · {domain.effectiveCount} efetivas
                </span>
              </summary>
              <ul className="mp-permissions-list">
                {domain.entries.map((entry) => (
                  <li
                    key={entry.code}
                    className={effective.has(entry.code) ? 'is-effective' : undefined}
                  >
                    <code>{entry.code}</code>
                    <small>
                      {entry.description}
                      {effective.has(entry.code) ? ' — efetiva' : ''}
                    </small>
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      </section>
    </>
  );
}
