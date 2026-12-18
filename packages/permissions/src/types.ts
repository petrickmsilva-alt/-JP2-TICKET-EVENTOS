export const profileTypes = ['MASTER_ADMIN', 'INTERNAL_OPERATOR', 'ORGANIZER', 'BUYER'] as const;
export type ProfileType = (typeof profileTypes)[number];
export type RoleScope = 'GLOBAL' | 'ORGANIZER';
export type GrantSymbol = 'A' | 'A+' | 'S' | 'C' | '—';

export interface PermissionDefinition {
  readonly code: string;
  readonly description: string;
  readonly grants: Readonly<Record<ProfileType, GrantSymbol>>;
  readonly requiresMfa: boolean;
}
