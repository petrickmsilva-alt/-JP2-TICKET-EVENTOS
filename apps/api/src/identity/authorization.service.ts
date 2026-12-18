import { Injectable, HttpStatus } from '@nestjs/common';
import { getPermissionDefinition } from '@jp2/permissions';
import { ApiException } from '../common/api-exception';
import type { Principal } from './principal';

@Injectable()
export class AuthorizationService {
  assert(principal: Principal, permissionCode: string, organizerId?: string): void {
    const definition = getPermissionDefinition(permissionCode);
    const grants = principal.permissions.get(permissionCode) ?? [];
    if (!definition || grants.length === 0) this.deny('PERMISSION_DENIED', 'Permission denied');

    const masterRequiresMfa = principal.profileTypes.includes('MASTER_ADMIN');
    if ((definition.requiresMfa || masterRequiresMfa) && !principal.mfaVerifiedAt) {
      this.deny('MFA_REQUIRED', 'A verified MFA session is required for this action');
    }

    if (organizerId) {
      const inScope = grants.some((grant) => grant.organizerId === organizerId
        || (grant.organizerId === null && (grant.profileType === 'MASTER_ADMIN' || grant.profileType === 'INTERNAL_OPERATOR')));
      if (!inScope) this.deny('ORGANIZER_SCOPE_DENIED', 'Permission denied for this organizer');
    }
  }

  organizerScope(principal: Principal, permissionCode: string): string[] | null {
    if (principal.isInternal) return null;
    const grants = principal.permissions.get(permissionCode) ?? [];
    return [...new Set(grants.map((grant) => grant.organizerId).filter((id): id is string => id !== null))];
  }

  assertInternal(principal: Principal): void {
    if (!principal.isInternal) this.deny('INTERNAL_ACCESS_REQUIRED', 'Internal operation access is required');
  }

  assertNotMasterSelfAction(principal: Principal, actorId: string): void {
    if (principal.id === actorId) this.deny('SELF_ACTION_DENIED', 'Self-action is forbidden');
  }

  private deny(code: string, detail: string): never {
    throw new ApiException(HttpStatus.FORBIDDEN, code, detail);
  }
}
