import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { FieldCrypto, type KycCase, type Prisma } from '@jp2/database';
import {
  kycCaseReviewSchema,
  kycProviderUpdateSchema,
  kycProviderCreateSchema,
  kycStartSimulateSchema,
  liveActivationSchema,
  kycWebhookEventSchema,
  type KycCasePresentation,
  type KycProviderConfigPresentation,
} from '@jp2/contracts';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { AuthorizationService } from '../identity/authorization.service';
import { IdempotencyService } from '../idempotency/idempotency.service';
import type { RequestContext } from '../common/request-context';
import { KycAdapterRegistry } from './kyc-adapter';

function presentCase(row: KycCase, internal: boolean): KycCasePresentation {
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

function presentPublicCase(row: KycCase) {
  return {
    id: row.id,
    status: row.status,
    environment: row.environment,
    referenceId: row.referenceId,
    manualReviewRequired: row.manualReviewRequired,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function presentConfig(row: {
  id: string; providerCode: string; environment: string; enabled: boolean;
  webhookSecretEncrypted: string | null; lastVerifiedAt: Date | null;
  version: number; createdAt: Date; updatedAt: Date;
}): KycProviderConfigPresentation {
  return {
    id: row.id,
    providerCode: row.providerCode,
    environment: row.environment as 'test' | 'live',
    enabled: row.enabled,
    webhookSecretConfigured: row.webhookSecretEncrypted !== null,
    lastVerifiedAt: row.lastVerifiedAt ? row.lastVerifiedAt.toISOString() : null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class KycService {
  private readonly crypto: FieldCrypto;

  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly adapterRegistry: KycAdapterRegistry,
  ) {
    const key = process.env.AUTH_ENCRYPTION_KEY;
    if (!key) throw new Error('AUTH_ENCRYPTION_KEY is required');
    this.crypto = new FieldCrypto(key);
  }

  /* ---------------- Configuração de provedores ---------------- */

  async listProviders(context: RequestContext): Promise<{ items: KycProviderConfigPresentation[] }> {
    const { principal } = context;
    this.authorization.assert(principal, 'kyc.providers.manage');
    return this.database.withPrincipal(principal, async (tx) => {
      const rows = await tx.kycProviderConfig.findMany({ orderBy: [{ environment: 'asc' }, { providerCode: 'asc' }] });
      return { items: rows.map((row) => presentConfig(row)) };
    });
  }

  async createProvider(context: RequestContext, input: unknown, key: string): Promise<KycProviderConfigPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'kyc.provider.created', entityType: 'kyc_provider_config', correlationId,
    }, async () => {
      this.authorization.assert(principal, 'kyc.providers.manage');
      const parsed = kycProviderCreateSchema.parse(input);
      if (parsed.environment === 'live' && (parsed.enabled ?? false)) {
        throw new ApiException(HttpStatus.CONFLICT, 'KYC_LIVE_REQUIRES_EXPLICIT_ACTIVATION', 'LIVE must be activated explicitly — create the config with enabled: false and use the activation endpoint');
      }
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'kyc.provider.create', key,
          request: { providerCode: parsed.providerCode, environment: parsed.environment, enabled: parsed.enabled ?? false },
          operation: async () => {
            const conflict = await tx.kycProviderConfig.findFirst({
              where: { providerCode: parsed.providerCode, environment: parsed.environment },
            });
            if (conflict) throw new ApiException(HttpStatus.CONFLICT, 'KYC_PROVIDER_EXISTS', 'A KYC provider config already exists for this provider and environment — update it instead');
            const created = await tx.kycProviderConfig.create({
              data: {
                providerCode: parsed.providerCode,
                environment: parsed.environment,
                enabled: parsed.enabled ?? false,
                webhookSecretEncrypted: parsed.webhookSecret ? this.crypto.encrypt(parsed.webhookSecret) : null,
                createdBy: principal.id,
                updatedBy: principal.id,
              },
            });
            await this.audit.record(tx, principal, {
              action: 'kyc.provider.created', entityType: 'kyc_provider_config', entityId: created.id,
              after: presentConfig(created), correlationId,
            });
            return { status: HttpStatus.CREATED, body: presentConfig(created) };
          },
        });
        return result.body;
      });
    });
  }

  async updateProvider(context: RequestContext, id: string, input: unknown, key: string): Promise<KycProviderConfigPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'kyc.provider.updated', entityType: 'kyc_provider_config', entityId: id, correlationId,
    }, async () => {
      this.authorization.assert(principal, 'kyc.providers.manage');
      const parsed = kycProviderUpdateSchema.parse(input);
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'kyc.provider.update', key,
          request: { id, version: parsed.version },
          operation: async () => {
            const row = await tx.kycProviderConfig.findFirst({ where: { id } });
            if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Provider config not found');
            if (row.version !== parsed.version) throw new ApiException(HttpStatus.CONFLICT, 'KYC_PROVIDER_VERSION_MISMATCH', 'Provider config was modified concurrently — reload and try again');
            if (parsed.enabled === true && row.environment === 'live') {
              throw new ApiException(HttpStatus.CONFLICT, 'KYC_LIVE_REQUIRES_EXPLICIT_ACTIVATION', 'Enable LIVE only through the explicit activation endpoint');
            }
            const changes: Record<string, unknown> = { version: { increment: 1 }, updatedBy: principal.id };
            if (parsed.enabled !== undefined) changes.enabled = parsed.enabled;
            if (parsed.webhookSecret !== undefined) changes.webhookSecretEncrypted = this.crypto.encrypt(parsed.webhookSecret);
            const updated = await tx.kycProviderConfig.update({ where: { id }, data: changes });
            await this.audit.record(tx, principal, {
              action: 'kyc.provider.updated', entityType: 'kyc_provider_config', entityId: updated.id,
              before: presentConfig(row), after: presentConfig(updated), correlationId,
            });
            return { status: HttpStatus.OK, body: presentConfig(updated) };
          },
        });
        return result.body;
      });
    });
  }

  /** Connectivity check — TEST somente; LIVE nunca é chamada neste ambiente. */
  async verifyProvider(context: RequestContext, id: string): Promise<KycProviderConfigPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'kyc.provider.verified', entityType: 'kyc_provider_config', entityId: id, correlationId,
    }, async () => {
      this.authorization.assert(principal, 'kyc.providers.manage');
      return this.database.withPrincipal(principal, async (tx) => {
        const row = await tx.kycProviderConfig.findFirst({ where: { id } });
        if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Provider config not found');
        if (row.environment === 'live') {
          throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'KYC_LIVE_NOT_REGISTERED', 'KYC LIVE is not wired in this environment — a formal registration is required before activation');
        }
        const adapter = this.adapterRegistry.resolve(row.providerCode, 'test');
        void adapter.providerCode; // resolve = connectivity check in TEST (adapter registration)
        const updated = await tx.kycProviderConfig.update({ where: { id }, data: { lastVerifiedAt: new Date() } });
        await this.audit.record(tx, principal, {
          action: 'kyc.provider.verified', entityType: 'kyc_provider_config', entityId: updated.id,
          after: presentConfig(updated), correlationId,
        });
        return presentConfig(updated);
      });
    });
  }

  /** Ativar LIVE explicitamente — exige justificativa e é sempre auditado. */
  async activateLive(context: RequestContext, id: string, input: unknown, key: string): Promise<KycProviderConfigPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'kyc.provider.live_activated', entityType: 'kyc_provider_config', entityId: id, correlationId,
    }, async () => {
      this.authorization.assert(principal, 'kyc.providers.manage');
      const parsed = liveActivationSchema.parse(input);
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'kyc.provider.live_activate', key,
          request: { id, reason: parsed.reason },
          operation: async () => {
            const row = await tx.kycProviderConfig.findFirst({ where: { id } });
            if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Provider config not found');
            if (row.environment !== 'live') throw new ApiException(HttpStatus.CONFLICT, 'KYC_LIVE_ENV_MISMATCH', 'Only LIVE-environment configs can be activated');
            if (row.enabled) throw new ApiException(HttpStatus.CONFLICT, 'KYC_LIVE_ALREADY_ENABLED', 'Provider is already enabled');
            if (row.version !== parsed.version) throw new ApiException(HttpStatus.CONFLICT, 'KYC_PROVIDER_VERSION_MISMATCH', 'Provider config was modified concurrently — reload and try again');
            const updated = await tx.kycProviderConfig.update({
              where: { id },
              data: { enabled: true, version: { increment: 1 }, updatedBy: principal.id },
            });
            await this.audit.record(tx, principal, {
              action: 'kyc.provider.live_activated', entityType: 'kyc_provider_config', entityId: updated.id,
              after: { ...presentConfig(updated), reason: parsed.reason }, correlationId,
            });
            return { status: HttpStatus.OK, body: presentConfig(updated) };
          },
        });
        return result.body;
      });
    });
  }

  /* ---------------- Casos KYC ---------------- */

  async listCases(context: RequestContext, organizerId: string): Promise<Record<string, unknown>> {
    const { principal } = context;
    this.authorization.assert(principal, 'kyc.cases.read');
    const visible = principal.isInternal || principal.organizerIds.includes(organizerId);
    if (!visible) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Organizer not found');
    return this.database.withPrincipal(principal, async (tx) => {
      const organizer = await tx.organizer.findFirst({ where: { id: organizerId }, select: { id: true } });
      if (!organizer) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Organizer not found');
      const rows = await tx.kycCase.findMany({ where: { organizerId }, orderBy: { createdAt: 'desc' }, take: 20 });
      const items = rows.map((row) => principal.isInternal ? presentCase(row, true) : presentPublicCase(row));
      return { items, latest: items[0] ?? null };
    });
  }

  async startCase(context: RequestContext, organizerId: string, key: string): Promise<unknown> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'kyc.case.started', entityType: 'kyc_case', organizerId, correlationId,
    }, async () => {
      this.authorization.assert(principal, 'kyc.cases.manage', organizerId);
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'kyc.case.start', key, organizerId,
          request: { organizerId },
          operation: async () => {
            const organizer = await tx.organizer.findFirst({ where: { id: organizerId } });
            if (!organizer) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Organizer not found');
            const open = await tx.kycCase.findFirst({
              where: { organizerId, status: { in: ['PENDING', 'UNDER_REVIEW', 'MANUAL_REVIEW', 'REQUIRES_ACTION'] } },
              orderBy: { createdAt: 'desc' },
            });
            if (open) throw new ApiException(HttpStatus.CONFLICT, 'KYC_CASE_ALREADY_OPEN', 'An open KYC case already exists for this organizer — wait for the provider or simulate the review');
            const config = await tx.kycProviderConfig.findFirst({
              where: { enabled: true, environment: 'test' },
              orderBy: { createdAt: 'asc' },
            });
            if (!config) {
              throw new ApiException(HttpStatus.CONFLICT, 'KYC_NO_PROVIDER_ENABLED', 'No KYC provider is enabled — register and enable one before starting a validation');
            }
            const adapter = this.adapterRegistry.resolve(config.providerCode, 'test');
            const start = await adapter.start({ organizerId });
            const created = await tx.kycCase.create({
              data: {
                organizerId,
                providerCode: adapter.providerCode,
                environment: adapter.environment,
                status: 'PENDING',
                referenceId: start.referenceId,
              },
            });
            await tx.organizer.updateMany({
              where: { id: organizerId },
              data: { onboardingStatus: 'UNDER_REVIEW', version: { increment: 1 } },
            });
            await this.onboardingEvent(tx, {
              organizerId, actorId: principal.id, type: 'KYC_STARTED',
              payload: { caseId: created.id, providerCode: adapter.providerCode, referenceId: start.referenceId },
            });
            return { status: HttpStatus.CREATED, body: presentCase(created, true) as unknown as Record<string, unknown> };
          },
        });
        return result;
      });
    });
  }

  /** Simula a conclusão assíncrona do provedor — somente TEST, com provedor TEST habilitado. */
  async simulateOutcome(context: RequestContext, organizerId: string, caseId: string, input: unknown): Promise<KycCasePresentation> {
    const { principal, correlationId } = context;
    this.authorization.assert(principal, 'kyc.cases.manage', organizerId);
    const parsed = kycStartSimulateSchema.parse(input);
    return this.database.withPrincipal(principal, async (tx) => {
      const row = await tx.kycCase.findFirst({ where: { id: caseId, organizerId } });
      if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'KYC case not found');
      if (row.environment !== 'test') throw new ApiException(HttpStatus.BAD_REQUEST, 'KYC_SIMULATE_TEST_ONLY', 'Outcome simulation is only available in the TEST environment');
      if (['PASSED', 'FAILED'].includes(row.status)) {
        throw new ApiException(HttpStatus.CONFLICT, 'KYC_CASE_CLOSED', `Case is already ${row.status}`);
      }
      return this.applyOutcome(tx, row, parsed.outcome, parsed.note ?? 'Simulated provider outcome (TEST only)', principal.id, correlationId);
    });
  }

  /** Aplica um resultado (via webhook autenticado ou simulação de TEST) — ponto único de decisão. */
  async applyOutcome(
    tx: Prisma.TransactionClient,
    row: KycCase,
    outcome: 'PASSED' | 'FAILED' | 'REQUIRES_ACTION',
    note: string,
    recordedBy: string | null,
    _correlationId: string | null,
  ): Promise<KycCasePresentation> {
    const status = outcome === 'PASSED' ? 'PASSED' : outcome === 'FAILED' ? 'FAILED' : 'REQUIRES_ACTION';
    const updated = await tx.kycCase.update({
      where: { id: row.id },
      data: {
        status,
        decisionNote: note,
        manualReviewRequired: outcome === 'REQUIRES_ACTION',
        evidenceHash: createHash('sha256').update(`${row.referenceId ?? row.id}|${outcome}|${note}`, 'utf8').digest('hex'),
        version: { increment: 1 },
      },
    });
    await tx.organizer.updateMany({
      where: { id: row.organizerId },
      data: { onboardingStatus: outcome === 'REQUIRES_ACTION' ? 'REQUIRES_ACTION' : 'UNDER_REVIEW' },
    });
    await this.onboardingEvent(tx, {
      organizerId: row.organizerId, actorId: recordedBy, type: 'KYC_OUTCOME',
      payload: { caseId: updated.id, outcome, note, referenceId: row.referenceId },
    });
    const fresh = await tx.kycCase.findFirst({ where: { id: updated.id } });
    return presentCase(fresh ?? updated, true);
  }

  /** Revisão manual de evidência (somente para casos em revisão humana). */
  async reviewCase(context: RequestContext, organizerId: string, caseId: string, input: unknown, key: string): Promise<KycCasePresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'kyc.case.review', entityType: 'kyc_case', entityId: caseId, organizerId, correlationId,
    }, async () => {
      this.authorization.assert(principal, 'kyc.cases.manage', organizerId);
      const parsed = kycCaseReviewSchema.parse(input);
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'kyc.case.review', key, organizerId,
          request: { caseId, decision: parsed.decision, note: parsed.note },
          operation: async () => {
            const row = await tx.kycCase.findFirst({ where: { id: caseId, organizerId } });
            if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'KYC case not found');
            if (row.version !== parsed.version) throw new ApiException(HttpStatus.CONFLICT, 'KYC_CASE_VERSION_MISMATCH', 'KYC case was modified concurrently — reload and try again');
            if (['PASSED', 'FAILED'].includes(row.status)) throw new ApiException(HttpStatus.CONFLICT, 'KYC_CASE_CLOSED', `Case is already ${row.status}`);
            const note = parsed.note ?? (parsed.decision === 'PASSED' ? 'Manual review — evidence accepted' : 'Manual review — evidence rejected');
            const updated = await tx.kycCase.update({
              where: { id: row.id },
              data: {
                status: parsed.decision === 'PASSED' ? 'PASSED' : 'FAILED',
                manualReviewRequired: false,
                manualReviewBy: principal.id,
                manualReviewAt: new Date(),
                decisionNote: note,
                version: { increment: 1 },
              },
            });
            await tx.organizer.updateMany({
              where: { id: organizerId },
              data: { onboardingStatus: parsed.decision === 'PASSED' ? 'UNDER_REVIEW' : 'REQUIRES_ACTION' },
            });
            await this.onboardingEvent(tx, {
              organizerId, actorId: principal.id, type: 'KYC_MANUAL_REVIEW',
              payload: { caseId: updated.id, decision: parsed.decision, note },
            });
            await this.audit.record(tx, principal, {
              action: 'kyc.case.reviewed', entityType: 'kyc_case', entityId: updated.id, organizerId,
              after: { decision: parsed.decision, note }, correlationId,
            });
            return { status: HttpStatus.OK, body: presentCase(updated, true) };
          },
        });
        return result.body;
      });
    });
  }

  /* ---------------- Webhook autenticado do provedor ---------------- */

  async handleWebhook(
    rawBody: Buffer | undefined,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<{ received: true; duplicate: boolean; caseId?: string }> {
    const verification = await this.verifyWebhookSignature(rawBody, headers);
    const eventParse = kycWebhookEventSchema.safeParse(verification.event);
    if (!eventParse.success) throw new ApiException(HttpStatus.BAD_REQUEST, 'WEBHOOK_BODY_INVALID', 'Unsupported KYC webhook event');
    const event = eventParse.data;
    return this.database.withSystem(async (tx) => {
      const existing = await tx.kycWebhookEvent.findFirst({
        where: { providerCode: verification.providerCode, providerEventId: event.providerEventId },
      });
      if (existing) {
        if (existing.referenceId !== event.referenceId || existing.outcome !== event.outcome) {
          throw new ApiException(HttpStatus.CONFLICT, 'KYC_WEBHOOK_CONFLICT', 'Event ID was already seen with different content');
        }
        return { received: true as const, duplicate: true as const, ...(existing.caseId ? { caseId: existing.caseId } : {}) };
      }
      const target = await tx.kycCase.findFirst({
        where: { referenceId: event.referenceId, status: { in: ['PENDING', 'UNDER_REVIEW', 'MANUAL_REVIEW', 'REQUIRES_ACTION'] } },
        orderBy: { createdAt: 'desc' },
      });
      if (!target) {
        await tx.kycWebhookEvent.create({
          data: {
            providerCode: verification.providerCode,
            providerEventId: event.providerEventId,
            referenceId: event.referenceId,
            outcome: event.outcome,
            payloadHash: verification.payloadHash,
            status: 'REJECTED',
          },
        });
        return { received: true as const, duplicate: false as const };
      }
      const updated = await this.applyOutcome(tx, target, event.outcome, event.notes ?? 'Provider webhook', null, null);
      try {
        await tx.kycWebhookEvent.create({
          data: {
            providerCode: verification.providerCode,
            providerEventId: event.providerEventId,
            referenceId: event.referenceId,
            outcome: event.outcome,
            payloadHash: verification.payloadHash,
            status: 'PROCESSED',
            caseId: updated.id,
          },
        });
      } catch {
        return { received: true as const, duplicate: true as const, caseId: updated.id };
      }
      return { received: true as const, duplicate: false as const, caseId: updated.id };
    });
  }

  private async verifyWebhookSignature(
    rawBody: Buffer | undefined,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<{ providerCode: string; event: unknown; payloadHash: string }> {
    if (!rawBody || rawBody.length === 0 || rawBody.length > 32_768) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'WEBHOOK_BODY_INVALID', 'Webhook body must be non-empty JSON up to 32 KiB');
    }
    const header = (name: string): string => {
      const value = headers[name.toLowerCase()];
      if (typeof value !== 'string' || !value) {
        throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'Webhook headers are missing or ambiguous');
      }
      return value;
    };
    const signature = header('x-kyc-signature');
    const tsHeader = header('x-kyc-timestamp');
    const tsSeconds = Number(tsHeader);
    if (!/^\d+$/u.test(tsHeader) || !Number.isSafeInteger(tsSeconds)) throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'Invalid timestamp');
    const now = Date.now();
    const tsMs = tsSeconds < 10_000_000_000 ? tsSeconds * 1000 : tsSeconds;
    if (Math.abs(now - tsMs) > 300_000 || tsMs > now + 30_000) throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_REPLAY_WINDOW', 'Webhook timestamp outside the replay window');
    const payloadHash = createHash('sha256').update(rawBody).digest('hex');
    let payload: unknown;
    try { payload = JSON.parse(rawBody.toString('utf8')); } catch {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'WEBHOOK_BODY_INVALID', 'Webhook body is not valid JSON');
    }
    const configs = await this.database.withSystem(async (tx) =>
      tx.kycProviderConfig.findMany({ where: { webhookSecretEncrypted: { not: null }, enabled: true } }));
    let matched: { providerCode: string } | null = null;
    for (const config of configs) {
      const secret = config.webhookSecretEncrypted ? this.crypto.decrypt(config.webhookSecretEncrypted) : null;
      if (!secret) continue;
      const p = payload as Record<string, unknown>;
      const manifest = `${p?.referenceId ?? ''}:${p?.providerEventId ?? ''}:${p?.outcome ?? ''}:${p?.occurredAt ?? ''}:${tsHeader}`;
      const expected = createHmac('sha256', secret).update(manifest, 'utf8').digest('hex');
      const candidate = Buffer.from(signature, 'hex');
      const ref = Buffer.from(expected, 'hex');
      if (candidate.length === ref.length && timingSafeEqual(candidate, ref)) {
        if (matched) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'WEBHOOK_AMBIGUOUS', 'Multiple KYC provider configs match — configure only one webhook secret');
        matched = { providerCode: config.providerCode };
      }
    }
    if (!matched) throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'Webhook signature verification failed');
    return { providerCode: matched.providerCode, event: payload, payloadHash };
  }

  /* ---------------- Internals ---------------- */

  private async onboardingEvent(tx: Prisma.TransactionClient, input: { organizerId: string; actorId: string | null; type: string; payload: unknown }): Promise<void> {
    await tx.organizerOnboardingEvent.create({
      data: {
        organizerId: input.organizerId,
        actorId: input.actorId,
        type: input.type,
        payload: (input.payload ?? undefined) as never,
      },
    });
  }
}
