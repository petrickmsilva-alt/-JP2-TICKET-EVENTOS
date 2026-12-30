import type { AdminModule } from '../admin-shell';
import type { SessionResponse } from '@jp2/contracts';

/**
 * Single source of truth for the admin sidebar.
 * Categories: OPERAÇÃO (command center + operational modules), GOVERNANÇA
 * (audit + security), ROADMAP (soon, never presented as working).
 * Permission-aware: a module without its read permission renders as
 * "Sem permissão" — visible but disabled, never mistakable for working.
 */
export function buildAdminModules(session: SessionResponse): AdminModule[] {
  const has = (permission: string) => session.permissions.includes(permission);
  const financeGranted = has('finance.settlements.read') || has('finance.read.internal')
    || has('finance.provider.manage') || has('finance.accounts.manage') || has('finance.payouts.manage');

  return [
    { id: 'overview', label: 'Visão geral', href: '/admin', icon: '◉', group: 'Operação' },
    { id: 'organizers', label: 'Organizadores', href: '/admin/organizers', icon: '◈', group: 'Operação', status: has('organizers.read') ? undefined : 'permission-denied' },
    { id: 'events', label: 'Eventos', href: '/admin/events', icon: '▤', group: 'Operação', status: has('events.read.internal') ? undefined : 'permission-denied' },
    { id: 'coupons', label: 'Cupons', href: '/admin/coupons', icon: '▢', group: 'Operação', status: has('coupons.read.internal') ? undefined : 'permission-denied' },
    { id: 'marketing', label: 'Marketing', href: '/admin/marketing', icon: '★', group: 'Operação', status: has('marketing.campaigns.read') ? undefined : 'permission-denied' },
    { id: 'finance', label: 'Financeiro', href: '/admin/finance', icon: '◇', group: 'Operação', status: financeGranted ? undefined : 'permission-denied' },
    { id: 'crm', label: 'CRM e onboarding', href: '/admin/crm', icon: '▸', group: 'Operação' },
    { id: 'audit', label: 'Auditoria', href: '/admin/audit', icon: '№', group: 'Governança', status: has('audit.read') ? undefined : 'permission-denied' },
    { id: 'security', label: 'Segurança', href: '/admin/security', icon: '🛡', group: 'Governança' },
    { id: 'team', label: 'Equipe', href: '/admin/team', icon: '❖', group: 'Governança', status: has('identity.users.manage') ? undefined : 'permission-denied' },
    { id: 'roadmap', label: 'Roadmap', href: '/admin/roadmap', icon: '◷', group: 'Roadmap' },
    { id: 'reports', label: 'Relatórios', href: '/admin/reports', icon: '▥', group: 'Roadmap', status: 'soon' },
    { id: 'notifications', label: 'Notificações', href: '/admin/notifications', icon: '◐', group: 'Roadmap', status: 'soon' },
    { id: 'settings', label: 'Configurações', href: '/admin/settings', icon: '⚙', group: 'Roadmap', status: 'soon' },
    { id: 'support', label: 'Suporte', href: '/admin/support', icon: '?', group: 'Roadmap', status: 'soon' },
  ];
}
