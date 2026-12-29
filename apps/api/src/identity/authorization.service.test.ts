import { describe, expect, it } from 'vitest';
import { AuthorizationService } from './authorization.service';
import type { Principal } from './principal';

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    id: 'user-a', email: 'a@jp2.local', fullName: 'A', status: 'ACTIVE', mfaEnabled: true, mustChangePassword: false,
    sessionId: 'session-a', sessionExpiresAt: new Date(), mfaVerifiedAt: new Date(), csrfTokenHash: 'hash', sessionTokenHash: 'token-hash',
    roles: [{ code: 'organizer_scope', profileType: 'ORGANIZER', scope: 'ORGANIZER', organizerId: 'org-a' }],
    profileTypes: ['ORGANIZER'], organizerIds: ['org-a'], isInternal: false,
    permissions: new Map([['events.read.internal', [{ roleCode: 'organizer_scope', profileType: 'ORGANIZER', organizerId: 'org-a' }]]]),
    ...overrides,
  };
}

describe('AuthorizationService', () => {
  it('denies unknown and ungranted permissions by default', () => {
    const service = new AuthorizationService();
    expect(() => service.assert(principal(), 'events.approve')).toThrow('Permission denied');
    expect(() => service.assert(principal(), 'permission.not_in_catalog')).toThrow('Permission denied');
  });

  it('does not let a valid ID from another organizer broaden scope', () => {
    const service = new AuthorizationService();
    expect(() => service.assert(principal(), 'events.read.internal', 'org-a')).not.toThrow();
    expect(() => service.assert(principal(), 'events.read.internal', 'org-b')).toThrow('Permission denied for this organizer');
  });

  it('requires MFA when the action is privileged', () => {
    const service = new AuthorizationService();
    const internal = principal({
      profileTypes: ['INTERNAL_OPERATOR'], isInternal: true, mfaVerifiedAt: null,
      permissions: new Map([['events.approve', [{ roleCode: 'event_approver', profileType: 'INTERNAL_OPERATOR', organizerId: null }]]]),
    });
    expect(() => service.assert(internal, 'events.approve', 'org-a')).toThrow('A verified MFA session is required');
  });
});
