/**
 * Team profiles — kept as a stable import path for the API. The REAL catalog
 * lives in @jp2/permissions (the seed, the contracts and the API all compose
 * exactly one set) so a profile can never drift between the layers.
 *
 * Anything that is not a real catalog subset, or a superset of another
 * profile, is a defect in the catalog — fix it there, never here. The Diretor
 * (MASTER_ADMIN) is intentionally NOT a team profile.
 */
export {
  TEAM_PROFILES,
  teamProfileByCode,
  teamProfileCodes,
  teamRoleCodeFor,
} from '@jp2/permissions';
export type { TeamProfileCode } from '@jp2/permissions';
