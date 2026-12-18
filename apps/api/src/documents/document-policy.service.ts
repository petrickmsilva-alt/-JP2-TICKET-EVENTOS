import { Injectable } from '@nestjs/common';
import { Prisma } from '@jp2/database';
import { unprocessable } from '../common/domain';

@Injectable()
export class DocumentPolicyService {
  async assertOrganizerRequirements(tx: Prisma.TransactionClient, organizerId: string): Promise<void> {
    const now = new Date();
    const requirements = await tx.documentRequirement.findMany({ where: {
      scope: 'ORGANIZER', mandatory: true, active: true,
      validFrom: { lte: now }, OR: [{ validUntil: null }, { validUntil: { gt: now } }],
    } });
    const missing: string[] = [];
    for (const requirement of requirements) {
      const document = await tx.organizerDocument.findFirst({ where: {
        organizerId, requirementId: requirement.id, status: 'APPROVED',
        OR: [{ validUntil: null }, { validUntil: { gt: now } }],
      }, orderBy: { createdAt: 'desc' } });
      if (!document) missing.push(requirement.documentType);
    }
    if (missing.length) unprocessable('DOCUMENT_REQUIRED', `Required organizer documents are not approved: ${missing.join(', ')}`);
  }

  async assertEventRequirements(
    tx: Prisma.TransactionClient,
    event: { id: string; organizerId: string; categoryId: string },
    actorId: string,
  ): Promise<void> {
    const now = new Date();
    const requirements = await tx.documentRequirement.findMany({ where: {
      scope: 'EVENT', mandatory: true, active: true,
      validFrom: { lte: now }, OR: [{ validUntil: null }, { validUntil: { gt: now } }],
      AND: [{ OR: [{ categoryId: null }, { categoryId: event.categoryId }] }],
    } });
    const missing: string[] = [];
    for (const requirement of requirements) {
      const document = await tx.eventDocument.findFirst({ where: {
        eventId: event.id, organizerId: event.organizerId, requirementId: requirement.id, status: 'APPROVED',
        OR: [{ validUntil: null }, { validUntil: { gt: now } }],
      }, orderBy: { createdAt: 'desc' } });
      const satisfied = Boolean(document);
      if (!satisfied) missing.push(requirement.documentType);
      await tx.eventDocumentCheck.create({ data: {
        eventId: event.id, organizerId: event.organizerId, requirementId: requirement.id,
        documentId: document?.id ?? null, status: satisfied ? 'SATISFIED' : 'PENDING',
        evaluatedAt: new Date(), evaluatedBy: actorId,
      } });
    }
    if (missing.length) unprocessable('DOCUMENT_REQUIRED', `Required event documents are not approved: ${missing.join(', ')}`);
  }
}
