import { createHash } from 'node:crypto';
import type { ReadStream } from 'node:fs';
import { HttpStatus, Injectable } from '@nestjs/common';
import type {
  DocumentRequirementInput, DocumentReviewInput, DocumentUploadMetadataInput,
} from '@jp2/contracts';
import { Prisma, type DocumentRequirement } from '@jp2/database';
import { AuditService } from '../audit/audit.service';
import { conflict, forbidden, notFound, unprocessable } from '../common/domain';
import type { RequestContext } from '../common/request-context';
import { DatabaseService } from '../database/database.service';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { AuthorizationService } from '../identity/authorization.service';
import { presentDocument, type DocumentRow } from './document.presenter';
import { StorageService } from './storage.service';

type DocumentKind = 'organizer' | 'event';
type DocumentDelegate = {
  findUnique(args: { where: { id: string } }): Promise<DocumentRow | null>;
  findMany(args: unknown): Promise<DocumentRow[]>;
  create(args: unknown): Promise<DocumentRow>;
  updateMany(args: unknown): Promise<{ count: number }>;
};

@Injectable()
export class DocumentsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  async upload(
    context: RequestContext, kind: DocumentKind, parentId: string,
    input: DocumentUploadMetadataInput, file: Express.Multer.File | undefined, key: string,
  ): Promise<Record<string, unknown>> {
    const { principal } = context;
    const permission = kind === 'event' ? 'documents.event.upload' : 'documents.organizer.upload';
    return this.audit.captureDenial(principal, {
      action: `documents.${kind}.upload`, entityType: `${kind}Document`, correlationId: context.correlationId,
    }, async () => {
      this.authorization.assert(principal, permission);
      if (!file) unprocessable('DOCUMENT_FILE_REQUIRED', 'A document file is required');
      let storageKey: string | null = null;
      try {
        return await this.database.withPrincipal(principal, async (tx) => {
          const organizerId = await this.resolveOrganizer(tx, kind, parentId);
          this.authorization.assert(principal, permission, organizerId);
          const result = await this.idempotency.run({
            tx, principal, endpoint: `documents.${kind}.upload`, key, organizerId,
            request: { kind, parentId, input, file: this.fileFingerprint(file) },
            operation: async () => {
              await this.assertRequirement(tx, kind, parentId, organizerId, input);
              this.storage.assertFile(file);
              const sha256 = createHash('sha256').update(file.buffer).digest('hex');
              storageKey = await this.storage.save(file);
              const data = {
                organizerId, requirementId: input.requirementId ?? null, documentType: input.documentType,
                status: 'PENDING', storageObjectKey: storageKey,
                originalFileName: file.originalname.slice(0, 255), mimeType: file.mimetype,
                sizeBytes: file.size, sha256, uploadedBy: principal.id, validUntil: input.validUntil ? new Date(input.validUntil) : null,
              };
              const row = kind === 'event'
                ? await tx.eventDocument.create({ data: { ...data, eventId: parentId } })
                : await tx.organizerDocument.create({ data });
              const body = presentDocument(row);
              await this.audit.record(tx, principal, {
                action: `documents.${kind}.uploaded`, entityType: `${kind}Document`, entityId: row.id,
                organizerId, after: body, correlationId: context.correlationId,
              });
              return { status: HttpStatus.CREATED, body };
            },
          });
          return result.body;
        });
      } catch (error) {
        // The filesystem cannot participate in the DB transaction. Remove a newly
        // written orphan if any subsequent statement or the transaction fails.
        if (storageKey) await this.storage.delete(storageKey).catch(() => undefined);
        throw error;
      }
    });
  }

  async review(
    context: RequestContext, kind: DocumentKind, id: string, input: DocumentReviewInput, key: string,
  ): Promise<Record<string, unknown>> {
    const { principal } = context;
    return this.audit.captureDenial(principal, {
      action: `documents.${kind}.review`, entityType: `${kind}Document`, entityId: id, correlationId: context.correlationId,
    }, async () => {
      this.authorization.assertInternal(principal);
      this.authorization.assert(principal, 'documents.review');
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: `documents.${kind}.review`, key, request: { kind, id, ...input },
          operation: async () => {
            const current = await this.delegate(tx, kind).findUnique({ where: { id } });
            if (!current) notFound();
            this.authorization.assert(principal, 'documents.review', current.organizerId);
            if (current.uploadedBy === principal.id) forbidden('SELF_REVIEW_DENIED', 'The uploader cannot review their own document');
            if (current.status !== 'PENDING') conflict('DOCUMENT_NOT_PENDING', 'Only pending documents can be reviewed');
            if (current.version !== input.version) conflict('VERSION_CONFLICT', 'Document changed concurrently');
            const status = input.decision;
            const updated = await this.delegate(tx, kind).updateMany({
              where: { id, version: input.version, status: 'PENDING' },
              data: {
                status, reviewedBy: principal.id, reviewedAt: new Date(),
                rejectionReason: status === 'REJECTED' ? input.note ?? null : null,
                version: { increment: 1 },
              },
            });
            if (updated.count !== 1) conflict('VERSION_CONFLICT', 'Document changed concurrently');
            const row = await this.delegate(tx, kind).findUnique({ where: { id } });
            if (!row) notFound();
            const body = presentDocument(row);
            await this.audit.record(tx, principal, {
              action: `documents.${kind}.${status === 'APPROVED' ? 'approved' : 'rejected'}`,
              entityType: `${kind}Document`, entityId: id, organizerId: row.organizerId,
              before: { status: current.status, version: current.version },
              after: { ...body, reviewNote: input.note ?? null }, correlationId: context.correlationId,
            });
            return { status: HttpStatus.OK, body };
          },
        });
        return result.body;
      });
    });
  }

  async list(context: RequestContext, kind: DocumentKind, parentId: string, limit: number, cursor: string | undefined): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'documents.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const organizerId = await this.resolveOrganizer(tx, kind, parentId);
      this.authorization.assert(principal, 'documents.read', organizerId);
      const where = kind === 'event' ? { eventId: parentId } : { organizerId: parentId };
      const rows = await this.delegate(tx, kind).findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      const page = rows.slice(0, limit);
      return {
        items: page.map((row) => presentDocument(row)),
        nextCursor: rows.length > limit ? page[page.length - 1]?.id ?? null : null,
      };
    });
  }

  async download(context: RequestContext, kind: DocumentKind, id: string): Promise<{ stream: ReadStream; row: DocumentRow }> {
    const { principal } = context;
    this.authorization.assert(principal, 'documents.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const row = await this.delegate(tx, kind).findUnique({ where: { id } });
      if (!row) notFound();
      this.authorization.assert(principal, 'documents.read', row.organizerId);
      await this.audit.record(tx, principal, {
        action: 'documents.downloaded', entityType: `${kind}Document`, entityId: id,
        organizerId: row.organizerId, after: { sha256: row.sha256 }, correlationId: context.correlationId,
      });
      return { stream: await this.storage.open(row.storageObjectKey), row };
    });
  }

  async createRequirement(context: RequestContext, input: DocumentRequirementInput, key: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    return this.audit.captureDenial(principal, {
      action: 'documents.requirements.create', entityType: 'documentRequirement', correlationId: context.correlationId,
    }, async () => {
      this.authorization.assertInternal(principal);
      this.authorization.assert(principal, 'catalog.manage');
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'documents.requirements.create', key, request: input,
          operation: async () => {
            const category = input.categoryCode
              ? await tx.eventCategory.findFirst({ where: { code: input.categoryCode, active: true } })
              : null;
            if (input.categoryCode && !category) unprocessable('CATEGORY_INVALID', 'Event category is invalid or inactive');
            let requirement: DocumentRequirement;
            try {
              requirement = await tx.documentRequirement.create({ data: {
                scope: input.scope, categoryId: category?.id ?? null, documentType: input.documentType,
                conditionJson: input.conditionJson as Prisma.InputJsonValue,
                conditionVersion: input.conditionVersion, mandatory: input.mandatory,
                validFrom: input.validFrom ? new Date(input.validFrom) : new Date(),
                validUntil: input.validUntil ? new Date(input.validUntil) : null,
              } });
            } catch (error) {
              if (this.errorCode(error) === 'P2002') conflict('REQUIREMENT_ALREADY_EXISTS', 'An equivalent document requirement already exists');
              throw error;
            }
            const body = this.presentRequirement(requirement);
            await this.audit.record(tx, principal, {
              action: 'documents.requirements.created', entityType: 'documentRequirement', entityId: requirement.id,
              after: body, correlationId: context.correlationId,
            });
            return { status: HttpStatus.CREATED, body };
          },
        });
        return result.body;
      });
    });
  }

  async listRequirements(context: RequestContext): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assertInternal(principal);
    this.authorization.assert(principal, 'catalog.read.internal');
    return this.database.withPrincipal(principal, async (tx) => ({
      items: (await tx.documentRequirement.findMany({ orderBy: { createdAt: 'desc' } })).map((row) => this.presentRequirement(row)),
    }));
  }

  private async resolveOrganizer(tx: Prisma.TransactionClient, kind: DocumentKind, parentId: string): Promise<string> {
    if (kind === 'event') {
      const event = await tx.event.findUnique({ where: { id: parentId }, select: { organizerId: true } });
      if (!event) notFound();
      return event.organizerId;
    }
    const organizer = await tx.organizer.findUnique({ where: { id: parentId }, select: { id: true } });
    if (!organizer) notFound();
    return organizer.id;
  }

  private async assertRequirement(
    tx: Prisma.TransactionClient, kind: DocumentKind, parentId: string, organizerId: string,
    input: DocumentUploadMetadataInput,
  ): Promise<void> {
    if (!input.requirementId) return;
    const requirement = await tx.documentRequirement.findFirst({
      where: { id: input.requirementId, scope: kind === 'event' ? 'EVENT' : 'ORGANIZER', active: true },
    });
    if (!requirement || requirement.documentType !== input.documentType) {
      unprocessable('REQUIREMENT_MISMATCH', 'Requirement and document type do not match');
    }
    if (kind === 'event' && requirement.categoryId) {
      const event = await tx.event.findUnique({ where: { id: parentId }, select: { categoryId: true, organizerId: true } });
      if (!event || event.organizerId !== organizerId || event.categoryId !== requirement.categoryId) {
        unprocessable('REQUIREMENT_NOT_APPLICABLE', 'Requirement does not apply to this event category');
      }
    }
  }

  private delegate(tx: Prisma.TransactionClient, kind: DocumentKind): DocumentDelegate {
    return (kind === 'event' ? tx.eventDocument : tx.organizerDocument) as unknown as DocumentDelegate;
  }

  private fileFingerprint(file: Express.Multer.File): Record<string, unknown> {
    return {
      name: file.originalname, mimeType: file.mimetype, size: file.size,
      sha256: createHash('sha256').update(file.buffer).digest('hex'),
    };
  }

  private presentRequirement(row: DocumentRequirement): Record<string, unknown> {
    return {
      id: row.id, scope: row.scope, categoryId: row.categoryId, documentType: row.documentType,
      conditionJson: row.conditionJson, conditionVersion: row.conditionVersion,
      mandatory: row.mandatory, active: row.active, validFrom: row.validFrom.toISOString(),
      validUntil: row.validUntil?.toISOString() ?? null, version: row.version,
    };
  }

  private errorCode(error: unknown): string | undefined {
    return error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined;
  }
}
