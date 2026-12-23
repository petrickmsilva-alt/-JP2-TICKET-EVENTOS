import { describe, expect, it } from 'vitest';
import { getPermissionDefinition, hasInitialGrant, initialPermissionCodes, permissionCatalog } from './index';

describe('RBAC catalog', () => {
  it('contains 83 unique actions derived from the normative matrix', () => {
    expect(permissionCatalog).toHaveLength(83);
    expect(new Set(permissionCatalog.map((item) => item.code)).size).toBe(83);
  });

  it('denies conditional grants by default', () => {
    expect(hasInitialGrant('MASTER_ADMIN', 'C')).toBe(false);
    expect(hasInitialGrant('INTERNAL_OPERATOR', 'A+')).toBe(false);
    expect(hasInitialGrant('ORGANIZER', 'C')).toBe(false);
    expect(initialPermissionCodes('INTERNAL_OPERATOR')).not.toContain('events.approve');
  });

  it('keeps master subject to explicit segregation rules', () => {
    expect(initialPermissionCodes('MASTER_ADMIN')).toContain('events.approve');
    expect(getPermissionDefinition('events.approve')?.requiresMfa).toBe(true);
    expect(getPermissionDefinition('events.create')?.requiresMfa).toBe(false);
  });

  it('rejects unknown permissions', () => {
    expect(getPermissionDefinition('events.unknown')).toBeUndefined();
    expect(initialPermissionCodes('BUYER')).not.toContain('events.unknown');
  });
});
