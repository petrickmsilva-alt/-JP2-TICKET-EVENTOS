import { describe, expect, it } from 'vitest';
import { hasGlobalMasterAdminGrant, isGlobalMasterAdminGrant, type MasterGrantLike } from './master-authorization';

const masterGrant: MasterGrantLike = {
  profileType: 'MASTER_ADMIN',
  scope: 'GLOBAL',
  organizerId: null,
  revokedAt: null,
};

describe('master-authorization — DB-grant semantics', () => {
  it('accepts the official global MASTER_ADMIN link', () => {
    expect(isGlobalMasterAdminGrant(masterGrant)).toBe(true);
    expect(hasGlobalMasterAdminGrant([masterGrant])).toBe(true);
  });

  it('rejects a revocation', () => {
    expect(isGlobalMasterAdminGrant({ ...masterGrant, revokedAt: new Date() })).toBe(false);
  });

  it('rejects an organizer-scoped grant', () => {
    expect(isGlobalMasterAdminGrant({ ...masterGrant, organizerId: '00000000-0000-0000-0000-000000000000' })).toBe(false);
  });

  it('rejects an organizer-scoped scope', () => {
    expect(isGlobalMasterAdminGrant({ ...masterGrant, scope: 'ORGANIZER' })).toBe(false);
  });

  it('rejects a non-MASTER profile', () => {
    expect(isGlobalMasterAdminGrant({ ...masterGrant, profileType: 'INTERNAL_OPERATOR' })).toBe(false);
    expect(isGlobalMasterAdminGrant({ ...masterGrant, profileType: 'ORGANIZER' })).toBe(false);
    expect(isGlobalMasterAdminGrant({ ...masterGrant, profileType: 'BUYER' })).toBe(false);
  });

  it('rejects a user with no grants at all', () => {
    expect(hasGlobalMasterAdminGrant([])).toBe(false);
  });

  it('rejects when the only grants are non-MASTER', () => {
    expect(hasGlobalMasterAdminGrant([
      { profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL', organizerId: null, revokedAt: null },
    ])).toBe(false);
  });

  it('accepts the MASTER link among mixed grants', () => {
    expect(hasGlobalMasterAdminGrant([
      { profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL', organizerId: null, revokedAt: null },
      masterGrant,
    ])).toBe(true);
  });

  it('honors an optional revokedAt field boundary', () => {
    expect(isGlobalMasterAdminGrant({ profileType: 'MASTER_ADMIN', scope: 'GLOBAL', organizerId: null, revokedAt: undefined })).toBe(true);
  });
});
