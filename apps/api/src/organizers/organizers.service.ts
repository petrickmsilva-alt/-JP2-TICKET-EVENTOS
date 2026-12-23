import { HttpStatus, Injectable } from '@nestjs/common';
import type {
  CreateContractInput, CreateOrganizerInput, OrganizerDecisionInput,
} from '@jp2/contracts';
import { FieldCrypto, Prisma, type Organizer } from '@jp2/database';
import { AuditService } from '../audit/audit.service';
import { assertFictitiousWorkflow, conflict, forbidden, iso, notFound, unprocessable } from '../common/domain';
import type { RequestContext } from '../common/request-context';
import { DatabaseService } from '../database/database.service';
import { DocumentPolicyService } from '../documents/document-policy.service';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { AuthorizationService } from '../identity/authorization.service';
import { presentOrganizer } from './organizer.presenter';

@Injectable()
export class OrganizersService {
  private readonly crypto: FieldCrypto;

  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly documentPolicy: DocumentPolicyService,
  ) {
    const key = process.env.AUTH_ENCRYPTION_KEY;
    if (!key) throw new Error('AUTH_ENCRYPTION_KEY is required');
    this.crypto = new FieldCrypto(key);
  }

  async list(context: RequestContext, filter: { organizerId?: string | undefined; status?: string | undefined; limit: number }): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'organizers.read');
    if (!principal.isInternal && filter.organizerId && !principal.organizerIds.includes(filter.organizerId)) notFound();
    return this.database.withPrincipal(principal, async (tx) => {
      const organizers = await tx.organizer.findMany({
        where: {
          ...(filter.organizerId ? { id: filter.organizerId } : {}),
          ...(!principal.isInternal && !filter.organizerId ? { id: { in: principal.organizerIds } } : {}),
          ...(filter.status ? { status: filter.status } : {}),
        },
        orderBy: { createdAt: 'desc' }, take: filter.limit,
      });
      return { items: organizers.map((organizer) => presentOrganizer(organizer, principal)) };
    });
  }

  async get(context: RequestContext, id: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'organizers.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const organizer = await this.getOrganizer(tx, id);
      this.authorization.assert(principal, 'organizers.read', organizer.id);
      return presentOrganizer(organizer, principal);
    });
  }

  async create(context: RequestContext, input: CreateOrganizerInput, key: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    return this.audit.captureDenial(principal, {
      action: 'organizers.create', entityType: 'organizer', correlationId: context.correlationId,
    }, async () => {
      this.authorization.assertInternal(principal);
      this.authorization.assert(principal, 'organizers.create');
      assertFictitiousWorkflow();
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'organizers.create', key, request: input,
          operation: async () => {
            if (input.primaryContactUserId) {
              const contact = await tx.user.findFirst({ where: { id: input.primaryContactUserId, status: 'ACTIVE' }, select: { id: true } });
              if (!contact) unprocessable('INVALID_CONTACT', 'Primary contact must be an active user');
            }
            let organizer: Organizer;
            try {
              organizer = await tx.organizer.create({ data: {
                legalName: input.legalName, tradeName: input.tradeName ?? null,
                taxIdEncrypted: this.crypto.encrypt(input.taxId), taxIdHash: this.crypto.hash(input.taxId),
                primaryContactUserId: input.primaryContactUserId ?? null,
                representativeName: input.representativeName ?? null,
                representativeDocumentHash: input.representativeDocument ? this.crypto.hash(input.representativeDocument) : null,
                createdBy: principal.id, status: 'DRAFT', isFictitious: true,
                registrationType: input.registrationType ?? 'PJ', onboardingStatus: 'INCOMPLETE',
              } });
            } catch (error) {
              if (this.errorCode(error) === 'P2002') conflict('ORGANIZER_ALREADY_EXISTS', 'An organizer with this tax ID already exists');
              throw error;
            }
            const body = presentOrganizer(organizer, principal);
            await this.audit.record(tx, principal, {
              action: 'organizers.created', entityType: 'organizer', entityId: organizer.id,
              organizerId: organizer.id, after: body, correlationId: context.correlationId,
            });
            return { status: HttpStatus.CREATED, body };
          },
        });
        return result.body;
      });
    });
  }

  async submit(context: RequestContext, id: string, version: number, key: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    return this.audit.captureDenial(principal, {
      action: 'organizers.submit', entityType: 'organizer', entityId: id,
      organizerId: id, correlationId: context.correlationId,
    }, async () => {
      this.authorization.assert(principal, 'organizers.update.registration');
      assertFictitiousWorkflow();
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'organizers.submit', key, organizerId: id,
          request: { id, version },
          operation: async () => {
            const organizer = await this.getOrganizer(tx, id);
            this.authorization.assert(principal, 'organizers.update.registration', organizer.id);
            if (organizer.status !== 'DRAFT') conflict('INVALID_ORGANIZER_STATE', 'Only DRAFT organizers can be submitted');
            this.assertVersion(organizer.version, version);
            const updated = await tx.organizer.updateMany({ where: { id, version }, data: {
              status: 'PENDING_VALIDATION', onboardingStatus: 'PENDING_VALIDATION', version: { increment: 1 },
            } });
            if (updated.count !== 1) conflict('VERSION_CONFLICT', 'Organizer changed concurrently');
            const current = await this.getOrganizer(tx, id);
            const body = presentOrganizer(current, principal);
            await this.audit.record(tx, principal, {
              action: 'organizers.submitted', entityType: 'organizer', entityId: id, organizerId: id,
              before: { status: organizer.status, version: organizer.version },
              after: body, correlationId: context.correlationId,
            });
            return { status: HttpStatus.OK, body };
          },
        });
        return result.body;
      });
    });
  }

  async validate(context: RequestContext, id: string, input: OrganizerDecisionInput, key: string): Promise<Record<string, unknown>> {
    return this.decision(context, id, input, key, 'validate');
  }

  async approve(context: RequestContext, id: string, input: OrganizerDecisionInput, key: string): Promise<Record<string, unknown>> {
    return this.decision(context, id, input, key, 'approve');
  }

  private async decision(
    context: RequestContext, id: string, input: OrganizerDecisionInput, key: string,
    action: 'validate' | 'approve',
  ): Promise<Record<string, unknown>> {
    const { principal } = context;
    const permission = action === 'validate' ? 'organizers.validate' : 'organizers.approve';
    return this.audit.captureDenial(principal, {
      action: `organizers.${action}`, entityType: 'organizer', entityId: id,
      organizerId: id, correlationId: context.correlationId,
    }, async () => {
      this.authorization.assertInternal(principal);
      this.authorization.assert(principal, permission);
      assertFictitiousWorkflow();
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: `organizers.${action}`, key, organizerId: id, request: { id, ...input },
          operation: async () => {
            const organizer = await this.getOrganizer(tx, id);
            this.authorization.assert(principal, permission, organizer.id);
            if (organizer.status !== 'PENDING_VALIDATION') conflict('INVALID_ORGANIZER_STATE', 'Organizer is not pending validation');
            this.assertVersion(organizer.version, input.version);
            if (organizer.createdBy === principal.id) forbidden(`SELF_${action.toUpperCase()}_DENIED`, 'The creator cannot perform this independent decision');
            if (action === 'validate') {
              if (organizer.validatedBy) conflict('ALREADY_VALIDATED', 'Organizer was already validated');
              await this.documentPolicy.assertOrganizerRequirements(tx, id);
            } else {
              if (!organizer.validatedBy || !organizer.validatedAt) unprocessable('VALIDATION_REQUIRED', 'Organizer validation is required before approval');
              await this.documentPolicy.assertOrganizerRequirements(tx, id);
            }
            const updated = await tx.organizer.updateMany({ where: { id, version: input.version }, data: action === 'validate' ? {
              validatedBy: principal.id, validatedAt: new Date(), validationNotes: input.note ?? null,
              version: { increment: 1 },
            } : {
              status: 'APPROVED', onboardingStatus: 'APPROVED',
              approvedBy: principal.id, approvedAt: new Date(), version: { increment: 1 },
            } });
            if (updated.count !== 1) conflict('VERSION_CONFLICT', 'Organizer changed concurrently');
            const current = await this.getOrganizer(tx, id);
            const body = presentOrganizer(current, principal);
            await this.audit.record(tx, principal, {
              action: `organizers.${action}d`, entityType: 'organizer', entityId: id, organizerId: id,
              before: presentOrganizer(organizer, principal), after: body,
              correlationId: context.correlationId,
            });
            return { status: HttpStatus.OK, body };
          },
        });
        return result.body;
      });
    });
  }

  async createContract(context: RequestContext, organizerId: string, input: CreateContractInput, key: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    return this.audit.captureDenial(principal, {
      action: 'organizers.contracts.manage', entityType: 'organizer', entityId: organizerId,
      organizerId, correlationId: context.correlationId,
    }, async () => {
      this.authorization.assertInternal(principal);
      this.authorization.assert(principal, 'organizers.contracts.manage');
      assertFictitiousWorkflow();
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'organizers.contracts.create', key, organizerId,
          request: { organizerId, ...input },
          operation: async () => {
            const organizer = await this.getOrganizer(tx, organizerId);
            this.authorization.assert(principal, 'organizers.contracts.manage', organizer.id);
            if (organizer.status !== 'APPROVED') unprocessable('ORGANIZER_NOT_APPROVED', 'Organizer must be approved before contracting');
            const latest = await tx.organizerContract.findFirst({ where: { organizerId }, orderBy: { version: 'desc' } });
            await tx.organizerContract.updateMany({ where: { organizerId, status: 'ACTIVE' }, data: { status: 'SUSPENDED' } });
            const contract = await tx.organizerContract.create({ data: {
              organizerId, contractNumber: input.contractNumber, version: (latest?.version ?? 0) + 1,
              status: 'ACTIVE', commercialModel: input.commercialModel,
              termsSnapshot: { ...input.termsSnapshot, fictitious: true, legalEffect: false },
              contractDocumentKey: `fictitious://${cryptoRandom()}`,
              validFrom: new Date(input.validFrom), validUntil: input.validUntil ? new Date(input.validUntil) : null,
              signedAt: new Date(), createdBy: principal.id, isFictitious: true,
            } });
            const body = this.presentContract(contract);
            await this.audit.record(tx, principal, {
              action: 'organizers.contracts.created_fictitious', entityType: 'organizer_contract',
              entityId: contract.id, organizerId, after: body, correlationId: context.correlationId,
            });
            return { status: HttpStatus.CREATED, body };
          },
        });
        return result.body;
      });
    });
  }

  async listContracts(context: RequestContext, organizerId: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'organizers.contracts.read');
    return this.database.withPrincipal(principal, async (tx) => {
      const organizer = await this.getOrganizer(tx, organizerId);
      this.authorization.assert(principal, 'organizers.contracts.read', organizer.id);
      const contracts = await tx.organizerContract.findMany({ where: { organizerId }, orderBy: { version: 'desc' } });
      return { items: contracts.map((contract) => this.presentContract(contract)) };
    });
  }

  private async getOrganizer(tx: Prisma.TransactionClient, id: string): Promise<Organizer> {
    const organizer = await tx.organizer.findUnique({ where: { id } });
    if (!organizer) notFound();
    return organizer;
  }

  private assertVersion(actual: number, expected: number): void {
    if (actual !== expected) conflict('VERSION_CONFLICT', 'The supplied version is stale');
  }

  private presentContract(contract: {
    id: string; organizerId: string; contractNumber: string; version: number; status: string;
    commercialModel: string | null; termsSnapshot: Prisma.JsonValue; validFrom: Date; validUntil: Date | null;
    signedAt: Date | null; createdBy: string; isFictitious: boolean;
  }): Record<string, unknown> {
    return {
      id: contract.id, organizerId: contract.organizerId, contractNumber: contract.contractNumber,
      version: contract.version, status: contract.status, commercialModel: contract.commercialModel,
      termsSnapshot: contract.termsSnapshot, validFrom: iso(contract.validFrom), validUntil: iso(contract.validUntil),
      signedAt: iso(contract.signedAt), createdBy: contract.createdBy, isFictitious: contract.isFictitious,
    };
  }

  private errorCode(error: unknown): string | null {
    return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : null;
  }
}

function cryptoRandom(): string {
  return globalThis.crypto.randomUUID();
}
