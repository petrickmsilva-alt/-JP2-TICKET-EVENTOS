export const DOCUMENT_MIME_TYPES = ['application/pdf', 'image/png', 'image/jpeg'] as const;
export const DOCUMENT_MAX_BYTES = 5 * 1024 * 1024;

export interface StoredDocumentMetadata {
  requirementId?: string;
  documentType: string;
  validUntil?: string;
}
