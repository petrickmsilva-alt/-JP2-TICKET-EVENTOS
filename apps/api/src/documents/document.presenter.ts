import type { EventDocument, OrganizerDocument } from '@jp2/database';
import { iso } from '../common/domain';

export type DocumentRow = OrganizerDocument | EventDocument;

/** Deliberately excludes storageObjectKey: object keys are never public API metadata. */
export function presentDocument(row: DocumentRow): Record<string, unknown> {
  return {
    id: row.id,
    eventId: 'eventId' in row ? row.eventId : null,
    organizerId: row.organizerId,
    requirementId: row.requirementId,
    documentType: row.documentType,
    status: row.status,
    originalFileName: row.originalFileName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    uploadedBy: row.uploadedBy,
    reviewedBy: row.reviewedBy,
    reviewedAt: iso(row.reviewedAt),
    rejectionReason: row.rejectionReason,
    validUntil: iso(row.validUntil),
    version: row.version,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}
