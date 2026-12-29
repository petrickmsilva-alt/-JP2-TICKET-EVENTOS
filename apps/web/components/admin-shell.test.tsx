import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { AdminShell, type AdminModule } from './admin-shell';

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/events',
}));

function modules(): AdminModule[] {
  return [
    { id: 'overview', label: 'Visão geral', href: '/admin', icon: '◉', group: 'Operação' },
    { id: 'events', label: 'Eventos', href: '/admin/events', icon: '▤', group: 'Operação' },
    { id: 'reports', label: 'Relatórios', href: '/admin/reports', icon: '▥', group: 'Roadmap', status: 'soon' },
    { id: 'security', label: 'Segurança', href: '/admin/security', icon: '🛡', group: 'Governança' },
  ];
}

function shell(children: ReactNode, over: Partial<Parameters<typeof AdminShell>[0]> = {}) {
  return (
    <AdminShell
      title="Diretor Master PlayX"
      subtitle="contato@masterplayx.com.br"
      onLogout={() => undefined}
      modules={modules()}
      {...over}
    >
      {children}
    </AdminShell>
  );
}

describe('AdminShell — módulos e honestidade', () => {
  it('renders every module grouped, with the active route highlighted from the URL', () => {
    const html = renderToStaticMarkup(shell(<p>conteúdo</p>));
    expect(html).toContain('Visão geral');
    expect(html).toContain('Eventos');
    expect(html).toContain('Relatórios');
    expect(html).toContain('Segurança');
    // aria-current on the route-active module (Eventos, since pathname is /admin/events)
    const currentAnchor = html.match(/<a[^>]*aria-current="page"[^>]*>/);
    expect(currentAnchor).not.toBeNull();
    expect(currentAnchor![0]).toContain('href="/admin/events"');
    expect(html).not.toMatch(/<a[^>]*href="\/admin"[^>]*aria-current="page"/);
  });

  it('marks soon modules as Em breve and disables them', () => {
    const html = renderToStaticMarkup(shell(<p>conteúdo</p>));
    expect(html).toContain('Em breve');
    // The soon module never links to a real route
    expect(html).not.toMatch(/href="\/admin\/reports"/);
  });

  it('disables permission-denied modules', () => {
    const mods = modules().map((m) => (m.id === 'security' ? { ...m, status: 'permission-denied' as const } : m));
    const html = renderToStaticMarkup(shell(<p>conteúdo</p>, { modules: mods }));
    expect(html).toContain('Sem permissão');
    expect(html).not.toMatch(/href="\/admin\/security"/);
  });

  it('presents the institutional identity in the topbar (role + contact email)', () => {
    const html = renderToStaticMarkup(shell(<p>conteúdo</p>));
    expect(html).toContain('Diretor Master PlayX');
    expect(html).toContain('contato@masterplayx.com.br');
    // Personal identity must never appear in the header
    expect(html).not.toContain('Master Admin');
  });

  it('renders the mobile drawer toggle and the collapse toggle for the sidebar', () => {
    const html = renderToStaticMarkup(shell(<p>conteúdo</p>));
    expect(html).toContain('Abrir menu de navegação');
    expect(html).toContain('Recolher menu lateral');
    expect(html).toContain('Fechar menu de navegação');
  });

  it('renders the environment chip when provided', () => {
    const html = renderToStaticMarkup(shell(<p>conteúdo</p>, { environmentChip: <span>HOMOLOGAÇÃO</span> }));
    expect(html).toContain('HOMOLOGAÇÃO');
  });
});
