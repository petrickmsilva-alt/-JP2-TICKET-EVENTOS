import { HttpStatus, Injectable } from '@nestjs/common';
import { FieldCrypto, type Organizer } from '@jp2/database';
import {
  correctionRequestCreateSchema,
  correctionReviewSchema,
  blockSchema,
  unblockSchema,
  onboardingDecisionSchema,
  updateRegistrationSchema,
  type CorrectionRequestPresentation,
  type OnboardingDetail,
  type OnboardingEventPresentation,
  type OnboardingIndicator,
  type OnboardingQueueItem,
  type RegistrationType,
} from '@jp2/contracts';
import { AuditService } from '../audit/audit.service';
import { ApiException } from '../common/api-exception';
import {
  conflict, forbidden, iso, notFound, unprocessable, assertFictitiousWorkflow,
} from '../common/domain';
import type { RequestContext } from '../common/request-context';
import { DatabaseService } from '../database/database.service';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { AuthorizationService } from '../identity/authorization.service';
import { presentOrganizer } from '../organizers/organizer.presenter';

@Injectable()
export class OnboardingService {
  private readonly crypto: FieldCrypto;

  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {
    const key = process.env.AUTH_ENCRYPTION_KEY;
    if (!key) throw new Error('AUTH_ENCRYPTION_KEY is required');
    this.crypto = new FieldCrypto(key);
  }

  /* ================= Consultação ================= */

  async queue(context: RequestContext, query: { status?: string | undefined; limit: number }): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assertInternal(principal);
    const statusFilter = query.status;
    return this.database.withPrincipal(principal, async (tx) => {
      const organizers = await tx.organizer.findMany({
        where: statusFilter ? { onboardingStatus: statusFilter } : {},
        orderBy: { createdAt: 'desc' },
        take: query.limit,
        include: {
          kycCases: { orderBy: { createdAt: 'desc' }, take: 1 },
          payoutAccount: { select: { validationStatus: true, payoutEnabled: true } },
        },
      });
      const items: OnboardingQueueItem[] = organizers.map((organizer) => {
        const account = organizer.payoutAccount;
        return {
          organizerId: organizer.id,
          legalName: organizer.legalName,
          tradeName: organizer.tradeName,
          status: organizer.status,
          onboardingStatus: organizer.onboardingStatus as OnboardingQueueItem['onboardingStatus'],
          registrationType: organizer.registrationType as RegistrationType,
          kycStatus: organizer.kycCases[0]?.status ?? 'NO_CASE',
          kycReferenceId: organizer.kycCases[0]?.referenceId ?? null,
          accountValidated: account?.validationStatus === 'VALIDATED',
          payoutEnabled: account?.payoutEnabled === true,
          version: organizer.version,
          createdAt: iso(organizer.createdAt) ?? organizer.createdAt.toISOString(),
        };
      });
      const indicators = this.indicators(organizers.map((organizer) => organizer.onboardingStatus), organizers.map((organizer) => organizer.status));
      return { items, indicators };
    });
  }

  private indicators(onboardingStatuses: string[], statuses: string[]): OnboardingIndicator[] {
    const count = (status: string) => onboardingStatuses.filter((item) => item === status).length;
    const blocked = statuses.filter((status) => status === 'SUSPENDED').length;
    return [
      { label: 'Aptos para repasse (cadastro + KYC + conta)', code: 'APTOS', count: onboardingStatuses.filter((item) => item === 'APPROVED').length },
      { label: 'Pendentes', code: 'PENDENTES', count: count('PENDING_VALIDATION') + count('INCOMPLETE') },
      { label: 'Bloqueados', code: 'BLOQUEADOS', count: blocked },
      { label: 'Em revisão (KYC)', code: 'EM_REVISAO', count: count('UNDER_REVIEW') },
      { label: 'Em correção', code: 'EM_CORRECAO', count: count('REQUIRES_ACTION') },
    ];
  }

  async detail(context: RequestContext, id: string): Promise<OnboardingDetail> {
    const { principal } = context;
    this.authorization.assert(principal, 'organizers.onboarding.read');
    const organizerScope = principal.isInternal ? null : principal.organizerIds;
    if (!principal.isInternal && !principal.organizerIds.includes(id)) notFound();
    return this.database.withPrincipal(principal, async (tx) => {
      const organizer = await tx.organizer.findFirst({ where: { id } });
      if (!organizer) notFound();
      const kycRow = await tx.kycCase.findFirst({ where: { organizerId: id }, orderBy: { createdAt: 'desc' } });
      const correctionRows = await tx.organizerCorrectionRequest.findMany({ where: { organizerId: id }, orderBy: { createdAt: 'desc' }, take: 10 });
      const events = await tx.organizerOnboardingEvent.findMany({ where: { organizerId: id }, orderBy: { createdAt: 'desc' }, take: 30 });
      return {
        organizerId: organizer.id,
        legalName: organizer.legalName,
        tradeName: organizer.tradeName,
        status: organizer.status,
        onboardingStatus: organizer.onboardingStatus as OnboardingDetail['onboardingStatus'],
        registrationType: organizer.registrationType as RegistrationType,
        representativeName: principal.isInternal ? organizer.representativeName : null,
        validationNotes: principal.isInternal ? organizer.validationNotes : null,
        version: organizer.version,
        isFictitious: organizer.isFictitious,
        kyc: principal.isInternal
          ? kycRow ? this.presentKycCase(kycRow, true) : null
          : kycRow ? this.presentKycCase(kycRow, false) : null,
        corrections: correctionRows.map((row) => this.presentCorrection(row)),
        history: this.presentHistory(events, principal.isInternal),
        ...(organizerScope ? {} : {}),
      };
    });
  }

  async history(context: RequestContext, id: string): Promise<{ items: OnboardingEventPresentation[] }> {
    const { principal } = context;
    this.authorization.assert(principal, 'organizers.onboarding.read');
    if (!principal.isInternal && !principal.organizerIds.includes(id)) notFound();
    return this.database.withPrincipal(principal, async (tx) => {
      const row = await tx.organizer.findFirst({ where: { id }, select: { id: true } });
      if (!row) notFound();
      const events = await tx.organizerOnboardingEvent.findMany({ where: { organizerId: id }, orderBy: { createdAt: 'desc' }, take: 100 });
      return { items: this.presentHistory(events, principal.isInternal) };
    });
  }

  /* ================= Decisão administrativa ================= */

  async approve(context: RequestContext, id: string, input: unknown, key: string): Promise<Record<string, unknown>> {
    return this.decide(context, id, input, key, 'approve');
  }

  async reject(context: RequestContext, id: string, input: unknown, key: string): Promise<Record<string, unknown>> {
    return this.decide(context, id, input, key, 'reject');
  }

  async requestComplement(context: RequestContext, id: string, input: unknown, key: string): Promise<Record<string, unknown>> {
    return this.decide(context, id, input, key, 'complement');
  }

  async block(context: RequestContext, id: string, input: unknown, key: string): Promise<Record<string, unknown>> {
    return this.decide(context, id, input, key, 'block');
  }

  async unblock(context: RequestContext, id: string, input: unknown, key: string): Promise<Record<string, unknown>> {
    return this.decide(context, id, input, key, 'unblock');
  }

  private async decide(
    context: RequestContext, id: string, input: unknown, key: string,
    action: 'approve' | 'reject' | 'complement' | 'block' | 'unblock',
  ): Promise<Record<string, unknown>> {
    const { principal, correlationId } = context;
    const permission = 'organizers.onboarding.manage';
    return this.audit.captureDenial(principal, {
      action: `organizers.onboarding.${action}`, entityType: 'organizer', entityId: id,
      organizerId: id, correlationId,
    }, async () => {
      this.authorization.assertInternal(principal);
      this.authorization.assert(principal, permission);
      switch (action) {
        case 'block':
          blockSchema.parse(input); break;
        case 'unblock':
          unblockSchema.parse(input); break;
        default:
          onboardingDecisionSchema.parse(input);
      }
      assertFictitiousWorkflow();
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: `organizers.onboarding.${action}`, key, organizerId: id,
          request: { id, action, note: (input as { note?: string }).note, version: (input as { version?: number }).version, reason: (input as { reason?: string }).reason },
          operation: async () => {
            const organizer = await tx.organizer.findFirst({ where: { id } });
            if (!organizer) notFound();
            // Segregação: o cadastro não é a aprovado pelo próprio criador.
            if (action === 'approve' && organizer.createdBy === principal.id) {
              forbidden('SELF_APPROVAL_DENIED', 'The organizer creator cannot approve the own cadastro');
            }
            let outcome: { organizer: Organizer; before: string; after: string };
            if (action === 'approve') outcome = await this.doApprove(tx, organizer, input as { note?: string; version: number }, principal, correlationId);
            else if (action === 'reject') outcome = await this.doReject(tx, organizer, input as { note?: string; version: number }, principal, correlationId);
            else if (action === 'complement') outcome = await this.doComplement(tx, organizer, input as { note?: string; version: number }, principal, correlationId);
            else if (action === 'block') outcome = await this.doBlock(tx, organizer, input as { reason: string; version: number }, principal, correlationId);
            else outcome = await this.doUnblock(tx, organizer, input as { reason?: string; version: number }, principal, correlationId);
            const body = presentOrganizer(outcome.organizer, principal);
            await this.audit.record(tx, principal, {
              action: `organizers.onboarding.${action}d`, entityType: 'organizer', entityId: id, organizerId: id,
              before: { onboardingStatus: outcome.before }, after: { onboardingStatus: body.onboardingStatus },
              correlationId,
            });
            await this.onboardingEvent(tx, {
              organizerId: id, actorId: principal.id, type: `ONBOARDING_${action.toUpperCase()}`,
              payload: { note: (input as { note?: string }).note ?? null, reason: (input as { reason?: string }).reason ?? null, before: outcome.before, after: outcome.after },
            });
            return { status: HttpStatus.OK, body };
          },
        });
        return result.body;
      });
    });
  }

  /* ================= Registro cadastral e correções ================= */

  /** Atualiza dados de cadastro (PF/PJ). Qualquer mudança sensível reinicia a validação. */
  async register(context: RequestContext, id: string, input: unknown, key: string): Promise<Record<string, unknown>> {
    const { principal, correlationId } = context;
    this.authorization.assertInternal(principal);
    this.authorization.assert(principal, 'organizers.onboarding.manage');
    const parsed = updateRegistrationSchema.parse(input);
    return this.audit.captureDenial(principal, {
      action: 'organizers.onboarding.register', entityType: 'organizer', entityId: id, organizerId: id, correlationId,
    }, async () => {
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'organizers.onboarding.register', key, organizerId: id,
          request: { id, registrationType: parsed.registrationType, representativeName: parsed.representativeName, validationNotes: parsed.validationNotes },
          operation: async () => {
            const organizer = await tx.organizer.findFirst({ where: { id } });
            if (!organizer) notFound();
            if (organizer.version !== parsed.version) conflict('VERSION_CONFLICT', 'Registration was modified by another process — reload and try again');
            const changes: Record<string, unknown> = { version: { increment: 1 } };
            if (parsed.registrationType !== undefined) changes.registrationType = parsed.registrationType;
            if (parsed.representativeName !== undefined) changes.representativeName = parsed.representativeName;
            if (parsed.representativeDocument !== undefined) changes.representativeDocumentHash = this.crypto.hash(parsed.representativeDocument);
            if (parsed.validationNotes !== undefined) changes.validationNotes = parsed.validationNotes;
            // Mudança cadastral encerrando validação: força novo ciclo se já estava aprovado.
            const sensitiveChange = parsed.registrationType !== undefined || parsed.representativeName !== undefined || parsed.representativeDocument !== undefined;
            const before = organizer.onboardingStatus;
            if (sensitiveChange) changes.onboardingStatus = 'PENDING_VALIDATION';
            const updated = await tx.organizer.update({ where: { id }, data: changes });
            await this.audit.record(tx, principal, {
              action: 'organizers.onboarding.register', entityType: 'organizer', entityId: id, organizerId: id,
              before: { onboardingStatus: before, registrationType: organizer.registrationType },
              after: { onboardingStatus: updated.onboardingStatus, registrationType: updated.registrationType },
              correlationId,
            });
            await this.onboardingEvent(tx, {
              organizerId: id, actorId: principal.id, type: 'CADASTRO_UPDATED',
              payload: { before, after: updated.onboardingStatus, fields: Object.keys(changes).filter((k) => !['version', 'onboardingStatus'].includes(k)).map((k) => k) },
            });
            return { status: HttpStatus.OK, body: presentOrganizer(updated, principal) };
          },
        });
        return result.body;
      });
    });
  }

  /** Organizador solicita correção cadastral (CORRIGIR) de autoria própria. */
  async correctionRequest(context: RequestContext, id: string, input: unknown, key: string): Promise<Record<string, unknown>> {
    const { principal, correlationId } = context;
    const parsed = correctionRequestCreateSchema.parse(input);
    return this.audit.captureDenial(principal, {
      action: 'organizers.onboarding.correct', entityType: 'organizer', entityId: id, organizerId: id, correlationId,
    }, async () => {
      const selfScope = principal.organizerIds;
      const isInternal = principal.isInternal;
      const scoped = isInternal || selfScope.includes(id);
      if (!scoped) notFound();
      this.authorization.assert(principal, isInternal ? 'organizers.onboarding.manage' : 'organizers.onboarding.correct', id);
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'organizers.onboarding.correct', key, organizerId: id,
          request: { id, reason: parsed.reason },
          operation: async () => {
            const organizer = await tx.organizer.findFirst({ where: { id } });
            if (!organizer) notFound();
            const open = await tx.organizerCorrectionRequest.findFirst({
              where: { organizerId: id, status: { in: ['REQUESTED', 'IN_REVIEW'] } },
              orderBy: { createdAt: 'desc' },
            });
            if (open) throw new ApiException(HttpStatus.CONFLICT, 'CORRECTION_REQUEST_OPEN', 'A correction request is already open — wait for the review');
            if (!isInternal && ['INCOMPLETE', 'PENDING_VALIDATION'].includes(organizer.onboardingStatus)) {
              throw new ApiException(HttpStatus.CONFLICT, 'CORRECTION_INVALID_STATUS', 'Correction is only possible when the cadastro is pending review or requires action');
            }
            const before = organizer.onboardingStatus;
            const created = await tx.organizerCorrectionRequest.create({
              data: {
                organizerId: id,
                status: 'REQUESTED',
                reason: parsed.reason,
                submittedBy: principal.id,
              },
            });
            await tx.organizer.updateMany({ where: { id }, data: { onboardingStatus: 'REQUIRES_ACTION', version: { increment: 1 } } });
            await this.onboardingEvent(tx, {
              organizerId: id, actorId: principal.id, type: 'CORRECTION_REQUESTED',
              payload: { correctionId: created.id, reason: parsed.reason, before, after: 'REQUIRES_ACTION' },
            });
            return {
              status: HttpStatus.CREATED,
              body: {
                id: created.id, status: created.status, reason: created.reason,
                submittedBy: created.submittedBy, reviewedBy: null, reviewNotes: null,
                decidedAt: null, createdAt: created.createdAt.toISOString(), updatedAt: created.updatedAt.toISOString(),
                onboardingStatus: 'REQUIRES_ACTION',
              },
            };
          },
        });
        return result.body;
      });
    });
  }

  /** Revisão de uma correção pelo administrador. */
  async reviewCorrection(context: RequestContext, id: string, correctionId: string, input: unknown, key: string): Promise<Record<string, unknown>> {
    const { principal, correlationId } = context;
    this.authorization.assertInternal(principal);
    this.authorization.assert(principal, 'organizers.onboarding.manage');
    const parsed = correctionReviewSchema.parse(input);
    return this.audit.captureDenial(principal, {
      action: 'organizers.onboarding.correction.review', entityType: 'organizer', entityId: id, organizerId: id, correlationId,
    }, async () => {
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'organizers.onboarding.correction.review', key, organizerId: id,
          request: { id, correctionId, approve: parsed.approve },
          operation: async () => {
            const correction = await tx.organizerCorrectionRequest.findFirst({ where: { id: correctionId, organizerId: id } });
            if (!correction) notFound();
            if (!['REQUESTED', 'IN_REVIEW'].includes(correction.status)) conflict('CORRECTION_NOT_PENDING', `Correction is already ${correction.status}`);
            const organizer = await tx.organizer.findFirst({ where: { id } });
            if (!organizer) notFound();
            const after = parsed.approve ? 'PENDING_VALIDATION' : 'REQUIRES_ACTION';
            const updated = await tx.organizerCorrectionRequest.update({
              where: { id: correction.id },
              data: {
                status: parsed.approve ? 'APPLIED' : 'REJECTED',
                reviewedBy: principal.id,
                reviewNotes: parsed.note ?? null,
                decidedAt: new Date(),
              },
            });
            await tx.organizer.updateMany({ where: { id }, data: { onboardingStatus: after, version: { increment: 1 } } });
            await this.onboardingEvent(tx, {
              organizerId: id, actorId: principal.id, type: 'CORRECTION_REVIEWED',
              payload: { correctionId: correction.id, approve: parsed.approve, note: parsed.note ?? null, before: 'REQUIRES_ACTION', after },
            });
            await this.audit.record(tx, principal, {
              action: 'organizers.onboarding.correction.reviewed', entityType: 'organizer', entityId: id, organizerId: id,
              after: { correctionId: correction.id, approve: parsed.approve }, correlationId,
            });
            return { status: HttpStatus.OK, body: this.presentCorrection(updated) as unknown as Record<string, unknown> };
          },
        });
        return result.body;
      });
    });
  }

  /* ================= Internals ================= */

  private async doApprove(tx: import('@jp2/database').Prisma.TransactionClient, organizer: Organizer, input: { note?: string; version: number }, actor: import('../identity/principal').Principal, _correlationId: string) {
    this.assertVersion(organizer.version, input.version);
    if (!['PENDING_VALIDATION', 'UNDER_REVIEW'].includes(organizer.onboardingStatus)) {
      unprocessable('INVALID_ONBOARDING_STATE', `Organizer cannot be approved from ${organizer.onboardingStatus}`);
    }
    // A aprovação definitiva exige evidência KYC PASSED (nunca decisão do próprio organizador).
    const latestCase = await tx.kycCase.findFirst({ where: { organizerId: organizer.id }, orderBy: { createdAt: 'desc' } });
    if (!latestCase || latestCase.status !== 'PASSED') {
      throw new ApiException(HttpStatus.CONFLICT, 'KYC_NOT_PASSED', 'A KYC PASSED case is required before the organizer can be approved');
    }
    const before = organizer.onboardingStatus;
    const updated = await tx.organizer.update({
      where: { id: organizer.id },
      data: {
        onboardingStatus: 'APPROVED', status: 'APPROVED',
        validatedBy: organizer.validatedBy ?? actor.id, validatedAt: organizer.validatedAt ?? new Date(),
        approvedBy: actor.id, approvedAt: new Date(),
        validationNotes: input.note ?? organizer.validationNotes,
        version: { increment: 1 },
      },
    });
    return { organizer: updated, before, after: 'APPROVED' };
  }

  private async doReject(tx: import('@jp2/database').Prisma.TransactionClient, organizer: Organizer, input: { note?: string; version: number }, _actor: import('../identity/principal').Principal, _correlationId: string) {
    this.assertVersion(organizer.version, input.version);
    if (organizer.onboardingStatus === 'APPROVED') {
      unprocessable('INVALID_ONBOARDING_STATE', 'An approved organizer cannot be rejected directly — block or request a correction first');
    }
    const before = organizer.onboardingStatus;
    const updated = await tx.organizer.update({
      where: { id: organizer.id },
      data: {
        onboardingStatus: 'REJECTED', status: 'REJECTED',
        validationNotes: input.note ?? organizer.validationNotes,
        version: { increment: 1 },
      },
    });
    return { organizer: updated, before, after: 'REJECTED' };
  }

  private async doComplement(tx: import('@jp2/database').Prisma.TransactionClient, organizer: Organizer, input: { note?: string; version: number }, _actor: import('../identity/principal').Principal, _correlationId: string) {
    this.assertVersion(organizer.version, input.version);
    if (organizer.onboardingStatus === 'APPROVED') {
      unprocessable('INVALID_ONBOARDING_STATE', 'An approved organizer cannot be sent back for complementation — reverse approval by blocking/correction instead');
    }
    if (!input.note || input.note.trim().length < 3) unprocessable('COMPLEMENT_NOTE_REQUIRED', 'A note is required when requesting complementation');
    const before = organizer.onboardingStatus;
    const updated = await tx.organizer.update({
      where: { id: organizer.id },
      data: { onboardingStatus: 'REQUIRES_ACTION', validationNotes: input.note, version: { increment: 1 } },
    });
    return { organizer: updated, before, after: 'REQUIRES_ACTION' };
  }

  private async doBlock(tx: import('@jp2/database').Prisma.TransactionClient, organizer: Organizer, input: { reason: string; version: number }, actor: import('../identity/principal').Principal, _correlationId: string) {
    this.assertVersion(organizer.version, input.version);
    if (organizer.status === 'SUSPENDED') conflict('ALREADY_BLOCKED', 'Organizer is already blocked');
    if (input.reason.trim().length < 3) unprocessable('BLOCK_REASON_REQUIRED', 'A block reason is required');
    if (organizer.createdBy === actor.id) forbidden('SELF_BLOCK_DENIED', 'The creator cannot block the own cadastro');
    const before = organizer.onboardingStatus;
    const updated = await tx.organizer.update({
      where: { id: organizer.id },
      data: { status: 'SUSPENDED', onboardingStatus: 'REQUIRES_ACTION', version: { increment: 1 } },
    });
    return { organizer: updated, before, after: 'REQUIRES_ACTION' };
  }

  private async doUnblock(tx: import('@jp2/database').Prisma.TransactionClient, organizer: Organizer, input: { reason?: string; version: number }, _actor: import('../identity/principal').Principal, _correlationId: string) {
    this.assertVersion(organizer.version, input.version);
    if (organizer.status !== 'SUSPENDED') conflict('NOT_BLOCKED', 'Organizer is not blocked');
    const before = organizer.onboardingStatus;
    const updated = await tx.organizer.update({
      where: { id: organizer.id },
      data: { status: 'PENDING_VALIDATION', onboardingStatus: 'PENDING_VALIDATION', version: { increment: 1 } },
    });
    return { organizer: updated, before, after: 'PENDING_VALIDATION' };
  }

  private presentCorrection(row: { id: string; organizerId: string; status: string; reason: string; submittedBy: string; reviewedBy: string | null; reviewNotes: string | null; decidedAt: Date | null; createdAt: Date; updatedAt: Date }): CorrectionRequestPresentation {
    return {
      id: row.id, organizerId: row.organizerId, status: row.status as CorrectionRequestPresentation['status'],
      reason: row.reason, submittedBy: row.submittedBy, reviewedBy: row.reviewedBy, reviewNotes: row.reviewNotes,
      decidedAt: iso(row.decidedAt), createdAt: iso(row.createdAt) ?? row.createdAt.toISOString(), updatedAt: iso(row.updatedAt) ?? row.updatedAt.toISOString(),
    };
  }

  private presentHistory(rows: Array<{ id: string; actorId: string | null; type: string; payload: unknown; createdAt: Date }>, internal: boolean): OnboardingEventPresentation[] {
    return rows.map((row) => ({
      id: row.id, type: row.type,
      actorId: internal ? row.actorId : null,
      payload: internal ? (row.payload as Record<string, unknown> | null) : null,
      createdAt: iso(row.createdAt) ?? row.createdAt.toISOString(),
    }));
  }

  private presentKycCase(row: import('@jp2/database').KycCase, internal: boolean) {
    return {
      id: row.id,
      organizerId: row.organizerId,
      providerCode: row.providerCode,
      environment: row.environment as 'test' | 'live',
      status: row.status,
      referenceId: row.referenceId,
      manualReviewRequired: row.manualReviewRequired,
      manualReviewBy: internal ? row.manualReviewBy : null,
      manualReviewAt: row.manualReviewAt ? row.manualReviewAt.toISOString() : null,
      decisionNote: internal ? row.decisionNote : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      version: row.version,
    };
  }

  private async onboardingEvent(tx: import('@jp2/database').Prisma.TransactionClient, input: { organizerId: string; actorId: string | null; type: string; payload: unknown }): Promise<void> {
    await tx.organizerOnboardingEvent.create({
      data: {
        organizerId: input.organizerId,
        actorId: input.actorId,
        type: input.type,
        payload: (input.payload ?? undefined) as never,
      },
    });
  }

  private assertVersion(actual: number, expected: number): void {
    if (actual !== expected) conflict('VERSION_CONFLICT', 'The supplied version is stale');
  }
}
