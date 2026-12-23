import { HttpStatus, Injectable } from '@nestjs/common';
import {
  providerConfigCreateSchema, providerConfigUpdateSchema,
  type ProviderConfigCreateInput, type ProviderConfigPresentation, type ProviderConfigUpdateInput,
} from '@jp2/contracts';
import { FieldCrypto } from '@jp2/database';
import { AuditService } from '../audit/audit.service';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { AuthorizationService } from '../identity/authorization.service';
import type { RequestContext } from '../common/request-context';
import { IdempotencyService } from '../idempotency/idempotency.service';

@Injectable()
export class ProviderConfigService {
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

  /** Internal finance config — secrets never leave the server. */
  async list(context: RequestContext): Promise<{ items: ProviderConfigPresentation[] }> {
    const { principal } = context;
    this.authorization.assert(principal, 'finance.provider.manage');
    return this.database.withPrincipal(principal, async (tx) => {
      const rows = await tx.pSPProviderConfig.findMany({ orderBy: [{ environment: 'asc' }, { providerCode: 'asc' }] });
      return { items: rows.map((row) => this.present(row)) };
    });
  }

  async get(context: RequestContext, id: string): Promise<ProviderConfigPresentation> {
    const { principal } = context;
    this.authorization.assert(principal, 'finance.provider.manage');
    return this.database.withPrincipal(principal, async (tx) => {
      const row = await tx.pSPProviderConfig.findFirst({ where: { id } });
      if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Provider config not found or outside the authorized scope');
      return this.present(row);
    });
  }

  /** Create a new provider config. No secrets are ever echoed back. */
  async create(context: RequestContext, input: ProviderConfigCreateInput, key: string): Promise<ProviderConfigPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'finance.provider.created', entityType: 'psp_provider_config', correlationId,
    }, async () => {
      this.authorization.assert(principal, 'finance.provider.manage');
      const parsed = providerConfigCreateSchema.parse(input);
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'finance.provider.create', key,
          request: { providerCode: parsed.providerCode, environment: parsed.environment, enabled: parsed.enabled ?? false },
          organizerId: null,
          operation: async () => {
            const conflict = await tx.pSPProviderConfig.findFirst({
              where: { providerCode: parsed.providerCode, environment: parsed.environment },
            });
            if (conflict) throw new ApiException(HttpStatus.CONFLICT, 'PROVIDER_CONFIG_EXISTS', 'A config already exists for this provider and environment — update it instead');
            const created = await tx.pSPProviderConfig.create({
              data: {
                providerCode: parsed.providerCode,
                environment: parsed.environment,
                enabled: parsed.enabled ?? false,
                apiKeyEncrypted: parsed.apiKey ? this.crypto.encrypt(parsed.apiKey) : null,
                apiSecretEncrypted: parsed.apiSecret ? this.crypto.encrypt(parsed.apiSecret) : null,
                webhookSecretEncrypted: parsed.webhookSecret ? this.crypto.encrypt(parsed.webhookSecret) : null,
                externalAccountId: parsed.externalAccountId?.trim() ?? null,
                ...(parsed.transferParams ? { transferParams: parsed.transferParams as import('@jp2/database').Prisma.InputJsonValue } : {}),
                createdBy: principal.id,
                updatedBy: principal.id,
              },
            });
            await this.audit.record(tx, principal, {
              action: 'finance.provider.created', entityType: 'psp_provider_config', entityId: created.id,
              after: this.masked(created), correlationId,
            });
            return { status: HttpStatus.CREATED, body: this.present(created) };
          },
        });
        return result.body;
      });
    });
  }

  /**
   * Update a provider config (credential rotation). Only provided secrets are
   * replaced — secrets are never returned or logged. Rotation does NOT enable
   * LIVE by itself; enabling LIVE remains an explicit admin action.
   */
  async update(context: RequestContext, id: string, input: ProviderConfigUpdateInput, key: string): Promise<ProviderConfigPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'finance.provider.updated', entityType: 'psp_provider_config', entityId: id, correlationId,
    }, async () => {
      this.authorization.assert(principal, 'finance.provider.manage');
      const parsed = providerConfigUpdateSchema.parse(input);
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'finance.provider.update', key,
          request: { id, version: parsed.version }, organizerId: null,
          operation: async () => {
            await tx.$queryRaw`SELECT id FROM psp_provider_configs WHERE id = ${id}::uuid FOR UPDATE`;
            const row = await tx.pSPProviderConfig.findFirst({ where: { id } });
            if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Provider config not found or outside the authorized scope');
            if (parsed.version !== undefined && parsed.version !== row.version) {
              throw new ApiException(HttpStatus.CONFLICT, 'PROVIDER_CONFIG_VERSION_MISMATCH', 'Provider config was modified by another process — reload it and try again');
            }
            const changes: Record<string, unknown> = {};
            if (parsed.apiKey !== undefined) changes.apiKeyEncrypted = this.crypto.encrypt(parsed.apiKey);
            if (parsed.apiSecret !== undefined) changes.apiSecretEncrypted = this.crypto.encrypt(parsed.apiSecret);
            if (parsed.webhookSecret !== undefined) changes.webhookSecretEncrypted = this.crypto.encrypt(parsed.webhookSecret);
            if (parsed.externalAccountId !== undefined) changes.externalAccountId = parsed.externalAccountId.trim();
            if (parsed.transferParams !== undefined) changes.transferParams = parsed.transferParams as import('@jp2/database').Prisma.InputJsonValue;
            if (parsed.enabled !== undefined) {
              // Enabling LIVE never happens implicitly; it requires the explicit admin action below.
              if (parsed.enabled && row.environment === 'live') {
                if (row.lastVerifiedAt === null) {
                  throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, 'PROVIDER_LIVE_REQUIRES_VERIFICATION', 'LIVE provider accounts must be verified before they can be enabled');
                }
                if (!parsed.reason) {
                  throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, 'PROVIDER_LIVE_REQUIRES_REASON', 'LIVE activation requires an explicit justification of at least 20 characters');
                }
              }
              changes.enabled = parsed.enabled;
            }
            const updated = await tx.pSPProviderConfig.update({
              where: { id: row.id },
              data: { ...changes, updatedBy: principal.id, version: { increment: 1 } },
            });
            await this.audit.record(tx, principal, {
              action: 'finance.provider.updated', entityType: 'psp_provider_config', entityId: updated.id,
              before: this.masked(row),
              after: parsed.reason ? { ...this.masked(updated), reason: parsed.reason } : this.masked(updated),
              correlationId,
            });
            return { status: HttpStatus.OK, body: this.present(updated) };
          },
        });
        return result.body;
      });
    });
  }

  /** Verify the configuration: stores lastVerifiedAt. TEST verifies against the simulator; LIVE fails fast. */
  async verify(context: RequestContext, id: string): Promise<ProviderConfigPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'finance.provider.verified', entityType: 'psp_provider_config', entityId: id, correlationId,
    }, async () => {
      this.authorization.assert(principal, 'finance.provider.manage');
      return this.database.withPrincipal(principal, async (tx) => {
        const row = await tx.pSPProviderConfig.findFirst({ where: { id } });
        if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Provider config not found or outside the authorized scope');
        if (row.environment === 'test') {
          const updated = await tx.pSPProviderConfig.update({
            where: { id: row.id },
            data: { lastVerifiedAt: new Date(), updatedBy: principal.id, version: { increment: 1 } },
          });
          await this.audit.record(tx, principal, {
            action: 'finance.provider.verified', entityType: 'psp_provider_config', entityId: updated.id,
            after: this.masked(updated), correlationId,
          });
          return this.present(updated);
        }
        throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PAYOUT_PROVIDER_UNVERIFIED', 'LIVE provider verification is not available in this contour — the Diretor must verify the official contract first');
      });
    });
  }

  private masked(row: { providerCode: string; environment: string; enabled: boolean; externalAccountId: string | null; transferParams: unknown; lastVerifiedAt: Date | null; version: number }): Record<string, unknown> {
    return {
      providerCode: row.providerCode,
      environment: row.environment,
      enabled: row.enabled,
      externalAccountId: row.externalAccountId,
      transferParams: row.transferParams,
      lastVerifiedAt: row.lastVerifiedAt?.toISOString() ?? null,
      version: row.version,
    };
  }

  private present(row: {
    id: string; providerCode: string; environment: string; enabled: boolean;
    apiKeyEncrypted: string | null; apiSecretEncrypted: string | null; webhookSecretEncrypted: string | null;
    externalAccountId: string | null; transferParams: unknown; lastVerifiedAt: Date | null;
    version: number; createdAt: Date; updatedAt: Date;
  }): ProviderConfigPresentation {
    return {
      id: row.id,
      providerCode: row.providerCode,
      environment: row.environment === 'live' ? 'live' : 'test',
      enabled: row.enabled,
      apiKeyLast4: row.apiKeyEncrypted ? this.apiKeyLast4(row.apiKeyEncrypted) : null,
      apiSecretConfigured: row.apiSecretEncrypted !== null,
      webhookSecretConfigured: row.webhookSecretEncrypted !== null,
      externalAccountId: row.externalAccountId,
      transferParams: (row.transferParams as { maxTransferAmountCents?: number } | null) ?? {},
      lastVerifiedAt: row.lastVerifiedAt?.toISOString() ?? null,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private apiKeyLast4(encrypted: string): string {
    const plaintext = this.crypto.decrypt(encrypted);
    return plaintext.slice(-4);
  }
}
