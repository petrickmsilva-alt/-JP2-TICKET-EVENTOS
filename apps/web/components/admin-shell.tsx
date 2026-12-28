'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';

export interface AdminModule {
  id: string;
  label: string;
  href: string;
  icon: string;
  badge?: string | undefined;
  disabled?: boolean | undefined;
  external?: boolean | undefined;
}

interface AdminShellProps {
  title: string;
  subtitle?: string | undefined;
  children: ReactNode;
  user: { fullName: string; email: string; profileTypes: string[] };
  onLogout: () => void;
  onLogoutBusy?: boolean | undefined;
  modules?: AdminModule[] | undefined;
  activeId?: string | undefined;
  onNavigate?: (id: string) => void | undefined;
}

const DEFAULT_MODULES: AdminModule[] = [
  { id: 'overview', label: 'Visão geral', href: '#overview', icon: '◉' },
  { id: 'events', label: 'Eventos', href: '#events', icon: '▤' },
  { id: 'organizers', label: 'Organizadores', href: '#organizers', icon: '◈' },
  { id: 'marketing', label: 'Marketing e cupons', href: '#marketing', icon: '★' },
  { id: 'finance', label: 'Financeiro', href: '#finance', icon: '◇' },
  { id: 'crm', label: 'CRM', href: '#crm', icon: '▸' },
  { id: 'audit', label: 'Auditoria', href: '#audit', icon: '№' },
  { id: 'organizador', label: 'Área do organizador', href: '/organizador', icon: '⇢', external: true },
  { id: 'checkin', label: 'Check-in', href: '/checkin', icon: '✔', external: true },
  { id: 'pedidos', label: 'Pedidos', href: '/pedidos', icon: '▤', external: true },
];

/**
 * SaaS-style admin shell: topbar, sidebar module nav and main content.
 * Modules that carry no backend today are visibly marked "Em breve" and are
 * never rendered as if they worked — the honesty is the feature.
 */
export function AdminShell({
  title,
  subtitle,
  children,
  user,
  onLogout,
  onLogoutBusy,
  modules = DEFAULT_MODULES,
  activeId,
  onNavigate,
}: AdminShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setMobileOpen(false); };
    if (!mobileOpen) return;
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen]);

  const navigate = (module: AdminModule) => {
    if (module.disabled) return;
    if (onNavigate) onNavigate(module.id);
    if (!module.external) {
      setMobileOpen(false);
      const target = document.getElementById(module.id);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }
  };

  return (
    <div className="mp-admin-shell">
      <header className="mp-admin-topbar">
        <div className="mp-admin-topbar-inner">
          <button
            type="button"
            className="mp-admin-menu-btn"
            aria-expanded={mobileOpen}
            aria-controls="mp-admin-modules"
            onClick={() => setMobileOpen((value) => !value)}
          >
            <span aria-hidden="true">☰</span> Módulos
          </button>
          <Link href="/" aria-label="Master PlayX — Página inicial" className="mp-admin-brand">
            <span className="mp-admin-brand-chip">
              <img src="/media/brand/masterplayx-logo.webp" alt="" width={1200} height={630} />
            </span>
          </Link>
          <div className="mp-admin-topbar-context">
            <p className="mp-admin-eyebrow">Painel administrativo</p>
            <h1 className="mp-admin-topbar-title">{title}</h1>
            {subtitle && <p className="mp-admin-topbar-sub">{subtitle}</p>}
          </div>
          <div className="mp-admin-user">
            <div className="mp-admin-user-meta">
              <strong>{user.fullName}</strong>
              <span>{user.email}</span>
            </div>
            <button type="button" className="mp-admin-logout" disabled={onLogoutBusy} onClick={onLogout}>
              {onLogoutBusy ? 'Saindo…' : 'Sair'}
            </button>
          </div>
        </div>
      </header>

      <div className="mp-admin-body">
        <aside className={`mp-admin-sidebar${mobileOpen ? ' is-open' : ''}`} id="mp-admin-modules" aria-label="Módulos">
          <nav aria-label="Módulos do painel">
            <ul className="mp-admin-nav">
              {modules.map((module) => {
                const active = activeId === module.id;
                const isExternal = module.external;
                return (
                  <li key={module.id}>
                    {isExternal ? (
                      <Link
                        href={module.href}
                        className={`mp-admin-nav-link${active ? ' is-active' : ''}${module.disabled ? ' is-disabled' : ''}`}
                        aria-disabled={module.disabled || undefined}
                        onClick={() => navigate(module)}
                      >
                        <span aria-hidden="true">{module.icon}</span>
                        <span>{module.label}</span>
                        {module.badge && <small>{module.badge}</small>}
                      </Link>
                    ) : (
                      <button
                        type="button"
                        className={`mp-admin-nav-link${active ? ' is-active' : ''}${module.disabled ? ' is-disabled' : ''}`}
                        aria-disabled={module.disabled || undefined}
                        disabled={module.disabled}
                        onClick={() => navigate(module)}
                      >
                        <span aria-hidden="true">{module.icon}</span>
                        <span>{module.label}</span>
                        {module.badge && <small>{module.badge}</small>}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="mp-admin-sidebar-foot">
            <p>Módulos sem backing nesta versão:</p>
            <ul>
              <li>Relatórios consolidados</li>
              <li>Usuários e permissões</li>
              <li>Participantes e check-in amplo</li>
              <li>Biblioteca de mídia</li>
              <li>Configurações</li>
            </ul>
            <p className="mp-admin-sidebar-foot-note">Eles são marcados — não inventados.</p>
          </div>
        </aside>

        <main className="mp-admin-main">{children}</main>
      </div>

      {mobileOpen && <button type="button" className="mp-admin-backdrop" aria-label="Fechar menu" onClick={() => setMobileOpen(false)} />}
    </div>
  );
}
