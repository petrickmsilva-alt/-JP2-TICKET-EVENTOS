import { generatedPermissions } from './generated';
import type { GrantSymbol, PermissionDefinition, ProfileType } from './types';

export * from './types';
export * from './team';

export const permissionCatalog: readonly PermissionDefinition[] = generatedPermissions;
export const permissionCodes = permissionCatalog.map((permission) => permission.code) as [string, ...string[]];

const catalogByCode = new Map(permissionCatalog.map((permission) => [permission.code, permission]));

export function getPermissionDefinition(code: string): PermissionDefinition | undefined {
  return catalogByCode.get(code);
}

export function isPermissionCode(code: string): boolean {
  return catalogByCode.has(code);
}

/** Initial grants only. C always starts denied, including for master profiles. */
export function hasInitialGrant(profile: ProfileType, symbol: GrantSymbol): boolean {
  if (symbol === 'A' || symbol === 'S') return true;
  return profile === 'MASTER_ADMIN' && symbol === 'A+';
}

export function initialPermissionCodes(profile: ProfileType): string[] {
  return permissionCatalog
    .filter((permission) => hasInitialGrant(profile, permission.grants[profile]))
    .map((permission) => permission.code);
}
