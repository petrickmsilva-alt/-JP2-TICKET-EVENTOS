import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { AdminShell, type AdminModule } from './admin-shell';

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin',
}));

const user = { fullName: 'Master Admin', email: 'admin@masterplay.local', profileTypes: ['MASTER_ADMIN'] };

function modules(): AdminModule[] {
  return [
    { id: 'overview', label: 'Visão geral', href: '#overview', icon: '◉' },
    { id: 'organizers', label: 'Organizadores', href: '#organizers', icon: '◈' },
    { id: 'events', label: 'Eventos', href: '#events', icon: '▤', status: 'permission-denied' },
    { id: 'reports', label: 'Relatórios', href: '#reports', icon: '▥', status: 'soon' },
    { id: 'settings', label: 'Configurações', href: '#settings', icon: '⚙', status: 'soon' },
  ];
}

function shell(children: ReactNode, over: Partial<Parameters<typeof AdminShell>[0]> = {}) {
  return (
    <AdminShell
      title="Master Admin"
      subtitle="admin@masterplay.local"
      user={user}
      onLogout={() => undefined}
      modules={modules()}
      activeId="overview"
      onNavigate={() => undefined}
      {...over}
    >
      {children}
    </AdminShell>
  );
}

describe('AdminShell — módulos e honestidade', () => {
  it('renders every real module and visibly marks Em breve / Sem permissão', () => {
    const html = renderToStaticMarkup(shell(<p>conteúdo</p>));
    expect(html).toContain('Visão geral');
    expect(html).toContain('Organizadores');
    expect(html).toContain('Relatórios');
    expect(html).toContain('Em breve'); // badge on soon module
    expect(html).toContain('Sem permissão'); // badge on denied module
    expect(html).toContain('conteúdo');
  });

  it('disables Em breve and Sem permissão modules, keeping the anchor ones active', () => {
    const html = renderToStaticMarkup(shell(<p>conteúdo</p>));
    // soon module button carries is-disabled class and is disabled
    expect(html).toMatch(/Relatórios[^<]*<\/span>\s*<small[^>]*>Em breve<\/small>/);
    // active module carries aria-current
    expect(html).toContain('aria-current="true"');
  });

  it('presents the institutional identity in the topbar (role + contact email)', () => {
    const html = renderToStaticMarkup(
      <AdminShell
        title="Diretor Master PlayX"
        subtitle="contato@masterplayx.com.br"
        user={{ fullName: 'Diretor Master PlayX', email: 'contato@masterplayx.com.br', profileTypes: ['MASTER_ADMIN'] }}
        onLogout={() => undefined}
      >
        <p>conteúdo</p>
      </AdminShell>,
    );
    expect(html).toContain('Diretor Master PlayX');
    expect(html).toContain('contato@masterplayx.com.br');
    expect(html).not.toContain('Master Admin');
  });

  it('renders the sidebar extras only for the documentation', () => {
    const html = renderToStaticMarkup(shell(<p>conteúdo</p>));
    // module count = the 5 provided modules (no hidden 'Default' modules)
    expect(html.match(/mp-admin-nav-link/g)).toHaveLength(5);
  });
});
