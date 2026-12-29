import { describe, expect, it } from 'vitest';
import { getPermissionDefinition, permissionCatalog } from '@jp2/permissions';
import { TEAM_PROFILES, teamRoleCodeFor, teamProfileByCode } from './team-profiles';

/**
 * Team profiles are composed from the REAL catalog — a profile is a real,
 * catalog-backed subset (never invented codes, never a superset of another
 * profile, never a master grant). These tests pin that contract down.
 */
describe('team profiles', () => {
  const allCodes = new Set(permissionCatalog.map((permission) => permission.code));

  it('every permission code exists in the real catalog', () => {
    for (const profile of TEAM_PROFILES) {
      for (const code of profile.permissionCodes) {
        expect(allCodes.has(code), `unknown code ${code}`).toBe(true);
      }
    }
  });

  it('the catalog is unchanged — 93 actions', () => {
    expect(permissionCatalog).toHaveLength(93);
  });

  it('profiles are explicit, non-empty subsets of the catalog — never the full master set', () => {
    for (const profile of TEAM_PROFILES) {
      expect(profile.permissionCodes.length).toBeGreaterThan(0);
      expect(profile.permissionCodes.length).toBeLessThan(permissionCatalog.length);
      for (const code of profile.permissionCodes) {
        expect(getPermissionDefinition(code)).toBeDefined();
      }
    }
  });

  it('no profile includes identity.users.manage — sócios never manage other users', () => {
    for (const profile of TEAM_PROFILES) {
      expect(profile.permissionCodes).not.toContain('identity.users.manage');
      expect(profile.permissionCodes).not.toContain('identity.users.read');
    }
  });

  it('no profile is a superset of another profile', () => {
    const sets = TEAM_PROFILES.map((profile) => ({ code: profile.code, set: new Set(profile.permissionCodes) }));
    for (const candidate of sets) {
      for (const other of sets) {
        if (candidate.code === other.code) continue;
        const isSuperset = [...other.set].every((code) => candidate.set.has(code));
        expect(isSuperset, `${candidate.code} should not be a superset of ${other.code}`).toBe(false);
      }
    }
  });

  it('role codes are stable, never colliding and never master-like', () => {
    const roleCodes = TEAM_PROFILES.map((profile) => teamRoleCodeFor(profile.code));
    expect(new Set(roleCodes).size).toBe(TEAM_PROFILES.length);
    for (const roleCode of roleCodes) {
      expect(roleCode).toMatch(/^TEAM_[A-Z_]+$/);
      expect(roleCode).not.toMatch(/^MASTER|ADMIN$/);
    }
  });

  it('every profile has a human-readable name and description', () => {
    for (const profile of TEAM_PROFILES) {
      expect(profile.name.length).toBeGreaterThan(3);
      expect(profile.description.length).toBeGreaterThan(10);
    }
  });

  it('profile lookup handles unknown codes', () => {
    expect(teamProfileByCode('NO_SUCH_PROFILE')).toBeUndefined();
    expect(teamProfileByCode('CONSULTA')?.name).toBe('Consulta');
  });
});
