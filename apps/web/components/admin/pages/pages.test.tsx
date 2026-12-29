// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionResponse } from '@jp2/contracts';
import { AdminDataContext, type AdminDataContext as Ctx } from '../admin-context';

import { DashboardPage } from './dashboard';
import { OrganizersPage } from './organizers';
import { EventsPage } from './events';
import { CouponsPage } from './coupons';
import { MarketingPage } from './marketing';
import { FinancePage } from './finance';
import { CrmPage } from './crm';
import { AuditPage } from './audit';
import { SecurityPage } from './security';

vi.mock('../../../lib/api', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../../lib/api')>();
  return { ...mod, apiFetch: vi.fn() };
});
import { apiFetch } from '../../../lib/api';

function session(permissions: string[]): SessionResponse {
  return {
    user: {
      id: '7d3ab52c-cf00-4d64-9f51-cff792de01f4', email: 'diretor@masterplay.local',
      fullName: 'Diretor Master PlayX', profileTypes: ['MASTER_ADMIN'], organizerIds: [], mfaEnabled: true,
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

const ALL = [
  'organizers.read', 'events.read.internal', 'coupons.read.internal', 'marketing.campaigns.read',
  'finance.settlements.read', 'finance.read.internal', 'audit.read', 'orders.read',
  'events.create', 'events.submit', 'events.approve', 'events.publish', 'events.suspend',
  'crm.analytics.read', 'crm.buyers.read', 'crm.segments.read', 'crm.campaigns.read',
  'crm.automations.read', 'crm.admin.manage', 'organizers.onboarding.read', 'organizers.onboarding.manage',
  'finance.provider.manage', 'kyc.providers.manage', 'finance.accounts.manage', 'finance.payouts.manage',
  'finance.settlements.read', 'finance.read.internal', 'finance.provider.manage',
];

const context: Ctx = {
  session: session([...new Set(ALL)]),
  organizers: [{ id: 'org-1', legalName: 'Exemplo Ltda', tradeName: null, status: 'APPROVED', version: 3, isFictitious: false }],
  events: [{ id: 'ev-1', title: 'Evento de Teste', slug: 'evento-teste', status: 'PUBLISHED', revision: 1, version: 1, startsAt: '2027-06-01T00:00:00.000Z' }],
  dataError: null,
  retryData: vi.fn(),
  refreshSession: vi.fn(),
  logout: vi.fn(),
  busy: false,
  dataLoading: false,
  homologation: false,
};

const apiFetchMock = vi.mocked(apiFetch);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  // design default: every source fails — pages must show failure/loading, not fake zeros
  apiFetchMock.mockRejectedValue(new Error('not mocked'));
});

describe('admin pages — smoke mount (no browser; designed data + mocked APIs)', () => {
  const pages: Array<[string, () => import('react').ReactElement]> = [
    ['Dashboard', () => <DashboardPage />],
    ['Organizadores', () => <OrganizersPage />],
    ['Eventos', () => <EventsPage />],
    ['Cupons', () => <CouponsPage />],
    ['Marketing', () => <MarketingPage />],
    ['Financeiro', () => <FinancePage />],
    ['CRM', () => <CrmPage />],
    ['Auditoria', () => <AuditPage />],
    ['Segurança', () => <SecurityPage />],
  ];

  for (const [name, renderPage] of pages) {
    it(`${name} mounts without exceptions`, () => {
      render(
        <AdminDataContext.Provider value={context}>
          {renderPage()}
        </AdminDataContext.Provider>,
      );
      expect(document.querySelector('.mp-page-head')).not.toBeNull();
    });
  }
});
