'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState, type ReactNode } from 'react';

export interface AdminModule {
  id: string;
  label: string;
  /** Real route ("/admin/organizers") — never an anchor. */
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
  onLogout: () => void;
  onLogoutBusy?: boolean | undefined;
  modules?: AdminModule[] | undefined;
  /** Environment chip rendered next to the logout action (never in the nav identity). */
  environmentChip?: ReactNode | undefined;
}

const STATUS_BADGE: Record<string, string> = {
  soon: 'Em breve',
  'permission-denied': 'Sem permissão',
};

/**
 * Enterprise admin shell — persistent dark sidebar + independent pages.
 * The sidebar groups modules by category (Operação / Governança / Roadmap),
 * highlights the active page from the route and keeps the soon/denied state honest.
 * Collapses on desktop (icon rail) and slides in from the left on mobile.
 */
export function AdminShell({
  title,
  subtitle,
  children,
  onLogout,
  onLogoutBusy,
  modules,
  environmentChip,
}: AdminShellProps) {
  const pathname = usePathname();
  const list = modules ?? [];
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const groups: Array<{ label: string; items: AdminModule[] }> = [];
  for (const module of list) {
    const label = module.group ?? 'Geral';
    const last = groups[groups.length - 1];
    if (label === last?.label) last.items.push(module);
    else groups.push({ label, items: [module] });
  }

  const isActive = (module: AdminModule) => {
    if (module.href === '/admin') return pathname === '/admin';
    return pathname === module.href || pathname.startsWith(`${module.href}/`);
  };

  const realCount = list.filter((module) => module.status !== 'soon' && module.status !== 'permission-denied').length;
  const soonCount = list.filter((module) => module.status === 'soon').length;

  const closeDrawer = () => setDrawerOpen(false);

  return (
    <div className={`mp-admin-shell${collapsed ? ' is-collapsed' : ''}`}>
      <header className="mp-admin-topbar">
        <div className="mp-admin-topbar-inner">
          <button
            type="button"
            className="mp-admin-mobile-toggle"
            aria-label="Abrir menu de navegação"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen(true)}
          >
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          </button>
          <button
            type="button"
            className="mp-admin-collapse-toggle"
            aria-label={collapsed ? 'Expandir menu lateral' : 'Recolher menu lateral'}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? '»' : '«'}
          </button>
          <div className="mp-admin-topbar-context">
            <p className="mp-admin-eyebrow">Painel administrativo</p>
            <h1 className="mp-admin-topbar-title">{title}</h1>
            {subtitle && <p className="mp-admin-topbar-sub">{subtitle}</p>}
          </div>
          <div className="mp-admin-topbar-right">
            {environmentChip}
            <a href="/" target="_blank" rel="noopener noreferrer" className="mp-admin-site-link" aria-label="Abrir a página pública do site em outra guia">
              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 4h6v6M20 4l-9 9" /><path d="M20 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5" /></svg>
              <span>VER SITE</span>
            </a>
            <button type="button" className="mp-admin-logout" disabled={onLogoutBusy} onClick={onLogout}>
              {onLogoutBusy ? 'Saindo…' : 'Sair'}
            </button>
          </div>
        </div>
      </header>

      {drawerOpen ? <div className="mp-admin-drawer-overlay" aria-hidden="true" onClick={closeDrawer} /> : null}

      <div className="mp-admin-body">
        <aside className={`mp-admin-sidebar${drawerOpen ? ' is-open' : ''}`} aria-label="Módulos do painel">
          <button type="button" className="mp-admin-mobile-close" aria-label="Fechar menu de navegação" onClick={closeDrawer}>×</button>
          <Link href="/" aria-label="Master PlayX — Página inicial" className="mp-admin-brand">
            <img src="/media/brand/masterplayx-logo.webp" alt="" width={72} height={40} />
            <span className="mp-admin-brand-text">
              <strong>Master PlayX</strong>
              <small>Painel administrativo</small>
            </span>
          </Link>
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
                        <Link
                          href={disabled ? '#' : module.href}
                          aria-label={module.label}
                          className={`mp-admin-nav-link${active ? ' is-active' : ''}${disabled ? ' is-disabled' : ''}`}
                          aria-current={active ? 'page' : undefined}
                          aria-disabled={disabled || undefined}
                          onClick={(event) => {
                            if (disabled) event.preventDefault();
                            closeDrawer();
                          }}
                        >
                          {content}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>
          <div className="mp-admin-sidebar-foot">
            <p className="mp-admin-sidebar-foot-note">
              {realCount} módulo(s) operacional(is){soonCount ? ` · ${soonCount} ainda indisponível(is)` : ''}
            </p>
          </div>
        </aside>

        <main className="mp-admin-main">{children}</main>
      </div>
    </div>
  );
}
