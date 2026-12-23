import type { Organizer } from '@jp2/database';
import { iso } from '../common/domain';
import type { Principal } from '../identity/principal';

export function presentOrganizer(organizer: Organizer, principal: Principal): Record<string, unknown> {
  return {
    id: organizer.id, legalName: organizer.legalName, tradeName: organizer.tradeName,
    status: organizer.status, onboardingStatus: organizer.onboardingStatus,
    registrationType: organizer.registrationType,
    primaryContactUserId: organizer.primaryContactUserId,
    createdBy: organizer.createdBy, validatedBy: organizer.validatedBy, validatedAt: iso(organizer.validatedAt),
    approvedBy: organizer.approvedBy, approvedAt: iso(organizer.approvedAt),
    version: organizer.version, isFictitious: organizer.isFictitious,
    createdAt: iso(organizer.createdAt), updatedAt: iso(organizer.updatedAt),
    ...(principal.isInternal ? { validationNotes: organizer.validationNotes, representativeName: organizer.representativeName } : {}),
  };
}
