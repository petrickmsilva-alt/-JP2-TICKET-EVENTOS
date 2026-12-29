import type { SessionResponse } from '@jp2/contracts';
import { getPermissionDefinition, type ProfileType, type RoleScope } from '@jp2/permissions';

export interface PrincipalRole {
  code: string;
  profileType: ProfileType;
  scope: RoleScope;
  organizerId: string | null;
}

export interface PermissionGrant {
  roleCode: string;
  profileType: ProfileType;
  organizerId: string | null;
}

export interface Principal {
  id: string;
  email: string;
  fullName: string;
  status: string;
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  sessionId: string;
  sessionExpiresAt: Date;
  mfaVerifiedAt: Date | null;
  csrfTokenHash: string;
  sessionTokenHash: string;
  roles: PrincipalRole[];
  profileTypes: ProfileType[];
  organizerIds: string[];
  isInternal: boolean;
  permissions: ReadonlyMap<string, PermissionGrant[]>;
}

export function toSessionResponse(principal: Principal): SessionResponse {
  const privilegedProfile = principal.profileTypes.some((profile) => profile === 'MASTER_ADMIN' || profile === 'INTERNAL_OPERATOR');
  const mfaVerified = principal.mfaVerifiedAt !== null;
  return {
    user: {
      id: principal.id,
      email: principal.email,
      fullName: principal.fullName,
      profileTypes: principal.profileTypes,
      organizerIds: principal.organizerIds,
      mfaEnabled: principal.mfaEnabled,
      mfaVerified,
    },
    permissions: [...principal.permissions.keys()].filter((code) => getPermissionDefinition(code)).sort(),
    roles: principal.roles,
    mfaRequired: !mfaVerified && (principal.mfaEnabled || privilegedProfile),
    mfaEnrollmentRequired: privilegedProfile && !principal.mfaEnabled,
    passwordChangeRequired: principal.mustChangePassword,
    expiresAt: principal.sessionExpiresAt.toISOString(),
  };
}
