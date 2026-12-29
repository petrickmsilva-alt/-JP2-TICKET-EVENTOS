import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SessionResponse } from '@jp2/contracts';
import { AdminDashboard } from './admin-dashboard';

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

describe('AdminDashboard', () => {
  it('renders nothing for an operator with no admin read permissions', () => {
    const html = renderToStaticMarkup(<AdminDashboard session={session([])} />);
    expect(html).toBe('');
  });

  it('renders heading, loading state and honest scope note for an internal operator', () => {
    const html = renderToStaticMarkup(
      <AdminDashboard session={session(['events.read.internal', 'orders.read'])} />,
    );
    expect(html).toContain('Visão geral do negócio');
    expect(html).toContain('Carregando visão geral');
    expect(html).not.toContain('0,00');
  });
});
