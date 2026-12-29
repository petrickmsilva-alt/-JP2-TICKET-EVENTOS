import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SessionResponse } from '@jp2/contracts';
import { EventManager } from './event-manager';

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

const organizers = [
  { id: '9d1af52c-cf00-4d64-9f51-cff792de01f4', legalName: 'Organizador A', tradeName: null, status: 'APPROVED' },
];

describe('EventManager', () => {
  it('renders nothing for an operator without events.read.internal', () => {
    const html = renderToStaticMarkup(<EventManager session={session([])} organizers={organizers} />);
    expect(html).toBe('');
  });

  it('renders loading and the create action when the operator may create events', () => {
    const html = renderToStaticMarkup(
      <EventManager session={session(['events.read.internal', 'events.create'])} organizers={organizers} />,
    );
    expect(html).toContain('Eventos no escopo');
    expect(html).toContain('Carregando eventos');
    expect(html).toContain('Criar evento');
  });

  it('hides create and actions for a read-only operator', () => {
    const html = renderToStaticMarkup(
      <EventManager session={session(['events.read.internal'])} organizers={organizers} />,
    );
    expect(html).toContain('Eventos no escopo');
    expect(html).not.toContain('Criar evento');
  });
});
