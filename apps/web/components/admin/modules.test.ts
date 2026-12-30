import { describe, expect, it } from 'vitest';
import type { SessionResponse } from '@jp2/contracts';
import { buildAdminModules } from './modules';

function session(permissions: string[]): SessionResponse {
  return {
    user: {
      id: '7d3ab52c-cf00-4d64-9f51-cff792de01f4', email: 'admin@masterplay.local',
      fullName: 'Master Admin', profileTypes: ['MASTER_ADMIN'], organizerIds: [], mfaEnabled: true,
      mfaVerified: true,
    },
    permissions,
    roles: [],
    mfaRequired: false,
    mfaEnrollmentRequired: false,
    passwordChangeRequired: false,
    expiresAt: '2027-01-01T00:00:00.000Z',
  };
}

describe('buildAdminModules', () => {
  it('groups modules into Operação / Governança / Roadmap in order', () => {
    const modules = buildAdminModules(session(['organizers.read', 'events.read.internal', 'coupons.read.internal', 'marketing.campaigns.read', 'finance.settlements.read', 'audit.read']));
    const groups = modules.map((m) => m.group);
    expect(groups).toEqual([
      'Operação', 'Operação', 'Operação', 'Operação', 'Operação', 'Operação', 'Operação',
      'Governança', 'Governança', 'Governança',
      'Roadmap', 'Roadmap', 'Roadmap', 'Roadmap', 'Roadmap',
    ]);
    expect(modules.find((m) => m.id === 'overview')).toMatchObject({ href: '/admin' });
    expect(modules.find((m) => m.id === 'organizers')).toMatchObject({ href: '/admin/organizers' });
    expect(modules.find((m) => m.id === 'events')).toMatchObject({ href: '/admin/events' });
    expect(modules.find((m) => m.id === 'coupons')).toMatchObject({ href: '/admin/coupons' });
    expect(modules.find((m) => m.id === 'marketing')).toMatchObject({ href: '/admin/marketing' });
    expect(modules.find((m) => m.id === 'finance')).toMatchObject({ href: '/admin/finance' });
    expect(modules.find((m) => m.id === 'crm')).toMatchObject({ href: '/admin/crm' });
    expect(modules.find((m) => m.id === 'audit')).toMatchObject({ href: '/admin/audit' });
    expect(modules.find((m) => m.id === 'security')).toMatchObject({ href: '/admin/security' });
    expect(modules.find((m) => m.id === 'team')).toMatchObject({ href: '/admin/team' });
    // the roadmap itself is a real page, not a fake 'soon' module
    expect(modules.find((m) => m.id === 'roadmap')).toMatchObject({ href: '/admin/roadmap' });
    expect(modules.find((m) => m.id === 'roadmap')?.status).toBeUndefined();
    expect(modules.find((m) => m.id === 'roadmap')?.group).toBe('Roadmap');
  });

  it('marks modules permission-denied exactly when the session lacks the read permission', () => {
    const modules = buildAdminModules(session(['organizers.read']));
    const byId = Object.fromEntries(modules.map((m) => [m.id, m]));
    expect(byId.organizers?.status).toBeUndefined();
    expect(byId.events?.status).toBe('permission-denied');
    expect(byId.coupons?.status).toBe('permission-denied');
    expect(byId.marketing?.status).toBe('permission-denied');
    expect(byId.finance?.status).toBe('permission-denied');
    expect(byId.audit?.status).toBe('permission-denied');
    expect(byId.team?.status).toBe('permission-denied');
  });

  it('keeps crm and security active regardless of the readable permissions', () => {
    const modules = buildAdminModules(session([]));
    const byId = Object.fromEntries(modules.map((m) => [m.id, m]));
    expect(byId.crm?.status).toBeUndefined();
    expect(byId.security?.status).toBeUndefined();
  });

  it('gates the team module behind identity.users.manage (Diretor-only)', () => {
    const withManage = buildAdminModules(session(['identity.users.manage']));
    const withReadOnly = buildAdminModules(session(['identity.users.read']));
    expect(withManage.find((m) => m.id === 'team')?.status).toBeUndefined();
    expect(withReadOnly.find((m) => m.id === 'team')?.status).toBe('permission-denied');
  });

  it('marks roadmap modules as soon and never presents them as working', () => {
    const modules = buildAdminModules(session(['organizers.read', 'events.read.internal', 'coupons.read.internal', 'marketing.campaigns.read', 'finance.settlements.read', 'audit.read']));
    for (const id of ['reports', 'notifications', 'settings', 'support']) {
      expect(modules.find((m) => m.id === id)?.status).toBe('soon');
    }
  });

  it('never presents a permission-denied module with an active href (no fake route)', () => {
    const modules = buildAdminModules(session(['organizers.read']));
    const denied = modules.filter((m) => m.status === 'permission-denied');
    expect(denied.length).toBeGreaterThan(0);
    for (const module of denied) {
      expect(module.href).toMatch(/^\/admin\//); // the route exists for honesty, but the shell blocks it
    }
  });
});
