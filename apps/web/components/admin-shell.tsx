'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

export interface AdminModule {
  id: string;
  label: string;
  /** Anchor target ("#overview") or a real route ("/organizador"). */
  href: string;
  icon: string;
  /**
   * 'soon' — no backend/interface yet: visible but disabled, never mistakable for working.
   * 'permission-denied' — real section, but this user lacks the permission.
   */
  status?: 'active' | 'soon' | 'permission-denied' | undefined;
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

/**
 * SaaS-style admin shell: black topbar + sticky module sidebar + main canvas.
 * Honesty is the feature: modules without backend/permission are visibly
 * marked — a "Em breve" module is never rendered as if it worked.
 */
export function AdminShell({
  title,
  subtitle,
  children,
  user,
  onLogout,
  onLogoutBusy,
  modules,
  activeId,
  onNavigate,
}: AdminShellProps) {
  const pathname = usePathname();
  const list = modules ?? [];

  const isActive = (module: AdminModule) => {
    if (module.href.startsWith('#')) return activeId === module.id;
    if (module.href === '/admin') return pathname === '/admin';
    return pathname.startsWith(module.href);
  };

  const navigate = (module: AdminModule) => {
    if (module.status === 'soon' || module.status === 'permission-denied') return;
    onNavigate?.(module.id);
    if (module.href.startsWith('#')) {
      const target = document.getElementById(module.id);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        window.history.replaceState(null, '', `#${module.id}`);
      }
    }
  };

  return (
    <div className="mp-admin-shell">
      <header className="mp-admin-topbar">
        <div className="mp-admin-topbar-inner">
          <Link href="/" aria-label="Master PlayX — Página inicial" className="mp-admin-brand">
            <img src="/media/brand/masterplayx-logo.webp" alt="" width={1200} height={630} />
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
        <aside className="mp-admin-sidebar" aria-label="Módulos do painel">
          <nav aria-label="Módulos">
            <ul className="mp-admin-nav">
              {list.map((module) => {
                const soon = module.status === 'soon';
                const denied = module.status === 'permission-denied';
                const disabled = soon || denied;
                const badge = soon ? 'Em breve' : denied ? 'Sem permissão' : undefined;
                const active = isActive(module);
                const content = (
                  <>
                    <span aria-hidden="true">{module.icon}</span>
                    <span>{module.label}</span>
                    {badge && <small>{badge}</small>}
                  </>
                );
                return (
                  <li key={module.id}>
                    {module.href.startsWith('#') ? (
                      <button
                        type="button"
                        className={`mp-admin-nav-link${active ? ' is-active' : ''}${disabled ? ' is-disabled' : ''}`}
                        aria-current={active ? 'true' : undefined}
                        aria-disabled={disabled || undefined}
                        disabled={disabled}
                        onClick={() => navigate(module)}
                      >
                        {content}
                      </button>
                    ) : (
                      <Link
                        href={module.href}
                        className={`mp-admin-nav-link${active ? ' is-active' : ''}${disabled ? ' is-disabled' : ''}`}
                        aria-current={active ? 'page' : undefined}
                        aria-disabled={disabled || undefined}
                        onClick={() => navigate(module)}
                      >
                        {content}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="mp-admin-sidebar-foot">
            <p>Legenda</p>
            <ul>
              <li>“Em breve” — módulo sem backing nesta versão</li>
              <li>“Sem permissão” — bloqueado pelo servidor</li>
            </ul>
          </div>
        </aside>

        <main className="mp-admin-main">{children}</main>
      </div>
    </div>
  );
}
