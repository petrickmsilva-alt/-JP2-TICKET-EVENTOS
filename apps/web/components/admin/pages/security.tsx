'use client';

import { useState } from 'react';
import { useAdminData } from '../admin-context';
import { PageHeader } from '../page-header';
import { PermissionBadges } from '../../views';
import { catalogByDomain, permissionCatalog } from '../../../lib/permission-catalog';

export function SecurityPage() {
  const { session, refreshSession, busy } = useAdminData();
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const grouped = catalogByDomain(permissionCatalog);
  const effective = new Set(session.permissions);

  return (
    <>
      <PageHeader
        eyebrow="Governança"
        title="Segurança e sessão"
        description="Identidade pessoal, sessão e permissões efetivas — o painel de identidade institutional pertence ao cabeçalho."
      />

      <section className="mp-admin-session-card" aria-labelledby="session-title">
        <div className="mp-admin-section-head">
          <div>
            <p className="mp-eyebrow">Sessão pessoal</p>
            <h2 id="session-title">Sessão e identidade</h2>
          </div>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => void refreshSession()} className="mp-button-secondary">Rotacionar sessão</button>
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

      <section className="mp-admin-section" aria-labelledby="permissions-title">
        <div className="mp-admin-section-head">
          <div>
            <p className="mp-eyebrow">RBAC</p>
            <h2 id="permissions-title">Catálogo de permissões</h2>
          </div>
          <div className="actions">
            <button
              type="button"
              className="mp-button-secondary"
              aria-expanded={advancedOpen}
              aria-controls="advanced-permissions"
              onClick={() => setAdvancedOpen((value) => !value)}
            >
              {advancedOpen ? 'Ocultar permissões avançadas' : `Ver ${permissionCatalog.length} permissões avançadas`}
            </button>
          </div>
        </div>
        <p className="muted mp-admin-section-desc">
          As {permissionCatalog.length} ações do catálogo RBAC (gerado a partir de RBAC_MATRIX.md) — destacadas as permissões efetivas da sessão corrente.
        </p>
        {advancedOpen ? (
          <div id="advanced-permissions" className="mp-permissions-advanced">
            {grouped.map(({ domain, entries }) => (
              <div key={domain} className="mp-permissions-domain">
                <p className="mp-permissions-domain-label">{domain} <span>({entries.length})</span></p>
                <ul className="mp-permissions-list">
                  {entries.map((entry) => (
                    <li key={entry.code} className={effective.has(entry.code) ? 'is-effective' : undefined}>
                      <code>{entry.code}</code>
                      <small>{entry.description}{effective.has(entry.code) ? ' — efetiva' : ''}</small>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted">Catálogo avançado oculto — {permissionCatalog.length} ações em {grouped.length} domínios.</p>
        )}
      </section>
    </>
  );
}
