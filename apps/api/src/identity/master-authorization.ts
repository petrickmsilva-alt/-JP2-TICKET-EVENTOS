/**
 * Homologação MASTER authorization.
 *
 * In the homologação environment the MASTER principal must be grounded in the
 * live, authenticated grant in the database — never in an email configured as
 * an environment variable. The pre-fix implementation compared the request
 * email against HOMOLOGACAO_MASTER_EMAIL (falling back to a development
 * placeholder when the variable was absent), which rejected the real director
 * identity with 401 INVALID_CREDENTIALS even though the account existed, was
 * ACTIVE, carried MFA and had a filled password hash.
 *
 * The link is valid when the user carries a GLOBAL-scoped MASTER_ADMIN grant
 * that has not been revoked:
 *   - profileType = MASTER_ADMIN
 *   - scope       = GLOBAL
 *   - organizerId = null (a GLOBAL grant, never organizer-scoped)
 *   - revokedAt   = null (the query filters revocation; this keeps the pure
 *                   helper honest on hand-built principal data)
 *
 * The DB role code for the MASTER_ADMIN profile is `master_global` (see
 * packages/database/src/seed-catalog.ts and homologacao-provision.ts). The
 * mission contract names the link "code = MASTER_ADMIN"; in this schema that
 * is literally satisfied by the profile/scope/scope-null/revoked-null semantics
 * above — profileType MASTER_ADMIN is the system-wide materialization of the
 * MASTER_ADMIN link the mission mandates, and it is also the exact predicate
 * the Mission 3 provisioning/preflight flows use (master_global role + GLOBAL
 * scope + organizerId null).
 */
export interface MasterGrantLike {
  /** PROFILE-TYPE of the role the grant points at (e.g. 'MASTER_ADMIN'). */
  profileType: string;
  /** Scope of the role the grant points at ('GLOBAL' | 'ORGANIZER'). */
  scope: string;
  /** Organizer the grant is scoped to (null for a global grant). */
  organizerId: string | null;
  /** Revocation timestamp (null or omitted for an active grant). */
  revokedAt?: Date | null | undefined;
}

export function isGlobalMasterAdminGrant(grant: MasterGrantLike): boolean {
  return grant.profileType === 'MASTER_ADMIN'
    && grant.scope === 'GLOBAL'
    && grant.organizerId === null
    && grant.revokedAt == null;
}

export function hasGlobalMasterAdminGrant(grants: readonly MasterGrantLike[]): boolean {
  return grants.some(isGlobalMasterAdminGrant);
}
