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
  /** Sidebar group label — rendered as a small section label. */
  group?: string | undefined;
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

const STATUS_BADGE: Record<string, string> = {
  soon: 'Em breve',
  'permission-denied': 'Sem permissão',
};

/**
 * SaaS-style admin shell: black topbar + grouped module sidebar + main canvas.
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

  const groups: Array<{ label: string; items: AdminModule[] }> = [];
  for (const module of list) {
    const label = module.group ?? 'Geral';
    const last = groups[groups.length - 1];
    if (label === last?.label) last.items.push(module);
    else groups.push({ label, items: [module] });
  }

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

  const realCount = list.filter((module) => module.status !== 'soon' && module.status !== 'permission-denied').length;
  const soonCount = list.filter((module) => module.status === 'soon').length;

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
            {groups.map((group) => (
              <div key={group.label} className="mp-admin-nav-group">
                <p className="mp-admin-nav-group-label">{group.label}</p>
                <ul className="mp-admin-nav">
                  {group.items.map((module) => {
                    const disabled = module.status === 'soon' || module.status === 'permission-denied';
                    const badge = module.status && STATUS_BADGE[module.status] ? STATUS_BADGE[module.status] : undefined;
                    const active = isActive(module);
                    const content = (
                      <>
                        <span className="mp-admin-nav-icon" aria-hidden="true">{module.icon}</span>
                        <span className="mp-admin-nav-text">{module.label}</span>
                        {badge && <small className="mp-admin-nav-chip">{badge}</small>}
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
              </div>
            ))}
          </nav>
          <div className="mp-admin-sidebar-foot">
            <p>Legenda</p>
            <ul>
              <li>“Em breve” — módulo sem backend nesta versão</li>
              <li>“Sem permissão” — bloqueado pelo servidor</li>
            </ul>
            <p className="mp-admin-sidebar-foot-note">{realCount} módulo(s) operacional(is){soonCount ? ` · ${soonCount} ainda indisponível(is)` : ''} — contados exatamente como aparecem nesta página.</p>
          </div>
        </aside>

        <main className="mp-admin-main">{children}</main>
      </div>
    </div>
  );
}
