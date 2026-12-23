import { HttpStatus, Injectable } from '@nestjs/common';
import {
  payoutAccountCreateSchema, payoutAccountUpdateSchema,
  type PayoutAccountCreateInput, type PayoutAccountPresentation,
  type PayoutAccountUpdateInput, type PayoutAccountHistoryEntry,
} from '@jp2/contracts';
import { FieldCrypto } from '@jp2/database';
import { AuditService } from '../audit/audit.service';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { AuthorizationService } from '../identity/authorization.service';
import type { Principal } from '../identity/principal';
import { IdempotencyService } from '../idempotency/idempotency.service';
import type { RequestContext } from '../common/request-context';

function toJson(value: Record<string, unknown>): import('@jp2/database').Prisma.InputJsonValue {
  return value as import('@jp2/database').Prisma.InputJsonValue;
}

/** Masked last-n helper — presentation only, never plaintext. */
function last4(plaintext: string): string {
  return plaintext.replace(/\D/gu, '').slice(-4) || plaintext.slice(-4);
}

@Injectable()
export class PayoutAccountService {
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

  /**
   * List accounts. Internal sees everything (optionally by organizer); organizers
   * see only their own account. National documents stay masked (last4 + type).
   */
  async list(context: RequestContext, query: { organizerId?: string | undefined }): Promise<{ items: PayoutAccountPresentation[] }> {
    const { principal } = context;
    this.authorization.assert(principal, 'finance.accounts.read');
    const visible = this.organizerScopeFor(principal);
    if (!principal.isInternal && (!query.organizerId || !visible.includes(query.organizerId))) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this account');
    }
    return this.database.withPrincipal(principal, async (tx) => {
      const rows = await tx.payoutAccount.findMany({
        where: {
          ...(query.organizerId ? { organizerId: query.organizerId } : {}),
          ...(!principal.isInternal ? { organizerId: { in: visible } } : {}),
        },
        orderBy: { createdAt: 'desc' },
      });
      return { items: rows.map((row) => this.present(row)) };
    });
  }

  async get(context: RequestContext, id: string): Promise<PayoutAccountPresentation> {
    const { principal } = context;
    this.authorization.assert(principal, 'finance.accounts.read');
    const visible = this.organizerScopeFor(principal);
    return this.database.withPrincipal(principal, async (tx) => {
      const row = await tx.payoutAccount.findFirst({ where: { id } });
      if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payout account not found or outside the authorized scope');
      if (!principal.isInternal && !visible.includes(row.organizerId)) {
        throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this account');
      }
      return this.present(row);
    });
  }

  /** Cadastrar conta de recebimento — organizer-scoped (si próprio) ou interno. */
  async create(context: RequestContext, input: PayoutAccountCreateInput, key: string): Promise<PayoutAccountPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'finance.accounts.created', entityType: 'payout_account', correlationId,
    }, async () => {
      const parsed = payoutAccountCreateSchema.parse(input);
      const organizerId = this.resolveOrganizerIdFor(principal, parsed.organizerId, 'create');
      const internal = principal.isInternal;
      this.authorization.assert(principal, internal ? 'finance.accounts.manage' : 'finance.accounts.self.manage', organizerId);
      // Self-service accounts are always created unvalidated and disabled —
      // status transitions are internal-only (internal validation happens via /validate).
      if (!internal) {
        if (parsed.validationStatus !== undefined && parsed.validationStatus !== 'PENDING_VALIDATION') {
          throw new ApiException(HttpStatus.FORBIDDEN, 'ACCOUNT_STATUS_INTERNAL_ONLY', 'Validation status changes are restricted to internal teams');
        }
        if (parsed.payoutEnabled !== undefined && parsed.payoutEnabled !== false) {
          throw new ApiException(HttpStatus.FORBIDDEN, 'ACCOUNT_STATUS_INTERNAL_ONLY', 'Validation status changes are restricted to internal teams');
        }
      }
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: internal ? 'finance.accounts.create' : 'finance.accounts.self.create', key,
          request: { organizerId, bankType: parsed.bankType, validationStatus: parsed.validationStatus },
          organizerId,
          operation: async () => {
            const organizer = await tx.organizer.findFirst({ where: { id: organizerId }, select: { id: true } });
            if (!organizer) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Organizer not found');
            const existing = await tx.payoutAccount.findUnique({ where: { organizerId } });
            if (existing) throw new ApiException(HttpStatus.CONFLICT, 'PAYOUT_ACCOUNT_EXISTS', 'An account already exists for this organizer — update it instead');
            const created = await tx.payoutAccount.create({
              data: {
                organizerId,
                beneficiaryName: parsed.beneficiaryName.trim(),
                documentType: parsed.documentType,
                documentEncrypted: this.crypto.encrypt(parsed.document.trim()),
                documentHash: this.crypto.hash(parsed.document.trim()),
                bankType: parsed.bankType,
                ...(parsed.bankType === 'pix'
                  ? { pixKeyEncrypted: this.crypto.encrypt(parsed.pixKey!.trim()) }
                  : {
                    bankCode: parsed.bankCode!.trim(),
                    bankBranch: parsed.bankBranch?.trim() ?? null,
                    bankAccountEncrypted: this.crypto.encrypt(parsed.bankAccountNumber!.trim()),
                    bankAccountType: parsed.bankAccountType ?? null,
                  }),
                pspAccountId: parsed.pspAccountId?.trim() ?? null,
                validationStatus: internal ? (parsed.validationStatus ?? 'PENDING_VALIDATION') : 'PENDING_VALIDATION',
                payoutEnabled: internal ? (parsed.payoutEnabled ?? false) : false,
                createdBy: principal.id,
                updatedBy: principal.id,
              },
            });
            await this.writeHistory(tx, created.id, 'CREATED', principal.id, null, this.masked(created));
            await this.audit.record(tx, principal, {
              action: 'finance.accounts.created', entityType: 'payout_account', entityId: created.id,
              organizerId, after: this.masked(created), correlationId,
            });
            return { status: HttpStatus.CREATED, body: this.present(created) };
          },
        });
        return result.body;
      });
    });
  }

  /** Atualiza a conta (organizer próprio ou interno). Histórico + auditoria. */
  async update(context: RequestContext, accountId: string, input: PayoutAccountUpdateInput, key: string): Promise<PayoutAccountPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'finance.accounts.updated', entityType: 'payout_account', entityId: accountId, correlationId,
    }, async () => {
      const parsed = payoutAccountUpdateSchema.parse(input);
      const internal = principal.isInternal;
      this.authorization.assert(principal, internal ? 'finance.accounts.manage' : 'finance.accounts.self.manage');
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: internal ? 'finance.accounts.update' : 'finance.accounts.self.update', key,
          request: { accountId, version: parsed.version }, organizerId: null,
          operation: async () => {
            await tx.$queryRaw`SELECT id FROM payout_accounts WHERE id = ${accountId}::uuid FOR UPDATE`;
            const row = await tx.payoutAccount.findFirst({ where: { id: accountId } });
            if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payout account not found or outside the authorized scope');
            this.assertAccountScope(principal, row.organizerId);
            if (parsed.version !== undefined && parsed.version !== row.version) {
              throw new ApiException(HttpStatus.CONFLICT, 'PAYOUT_ACCOUNT_VERSION_MISMATCH', 'Account was modified by another process — reload it and try again');
            }
            const before = this.masked(row);
            const changes: Record<string, unknown> = {};
            if (parsed.beneficiaryName !== undefined) changes.beneficiaryName = parsed.beneficiaryName.trim();
            if (parsed.document !== undefined) {
              changes.documentEncrypted = this.crypto.encrypt(parsed.document.trim());
              changes.documentHash = this.crypto.hash(parsed.document.trim());
            }
            if (parsed.bankType !== undefined) changes.bankType = parsed.bankType;
            if (parsed.pixKey !== undefined) changes.pixKeyEncrypted = this.crypto.encrypt(parsed.pixKey.trim());
            if (parsed.bankCode !== undefined) changes.bankCode = parsed.bankCode.trim();
            if (parsed.bankBranch !== undefined) changes.bankBranch = parsed.bankBranch.trim();
            if (parsed.bankAccountNumber !== undefined) changes.bankAccountEncrypted = this.crypto.encrypt(parsed.bankAccountNumber.trim());
            if (parsed.bankAccountType !== undefined) changes.bankAccountType = parsed.bankAccountType;
            if (parsed.pspAccountId !== undefined) changes.pspAccountId = parsed.pspAccountId.trim();

            // validation_status/payout_enabled/validation transitions are internal-only.
            if (parsed.validationStatus !== undefined || parsed.payoutEnabled !== undefined) {
              if (!internal) {
                throw new ApiException(HttpStatus.FORBIDDEN, 'ACCOUNT_STATUS_INTERNAL_ONLY', 'Validation status changes are restricted to internal teams');
              }
              changes.validationStatus = parsed.validationStatus;
              if (parsed.payoutEnabled !== undefined) changes.payoutEnabled = parsed.payoutEnabled;
            }
            const updated = await tx.payoutAccount.update({
              where: { id: row.id },
              data: {
                ...changes,
                updatedBy: principal.id,
                version: { increment: 1 },
              },
            });
            await this.writeHistory(tx, updated.id, 'UPDATED', principal.id, before, this.masked(updated));
            await this.audit.record(tx, principal, {
              action: 'finance.accounts.updated', entityType: 'payout_account', entityId: updated.id,
              organizerId: internal ? updated.organizerId : null, before, after: this.masked(updated), correlationId,
            });
            return { status: HttpStatus.OK, body: this.present(updated) };
          },
        });
        return result.body;
      });
    });
  }

  /** Validação/habilitação — interna. Evolução versionada e auditada. */
  async validate(context: RequestContext, accountId: string, input: PayoutAccountUpdateInput, key: string): Promise<PayoutAccountPresentation> {
    const { principal, correlationId } = context;
    return this.audit.captureDenial(principal, {
      action: 'finance.accounts.validated', entityType: 'payout_account', entityId: accountId, correlationId,
    }, async () => {
      this.authorization.assert(principal, 'finance.accounts.manage');
      const parsed = payoutAccountUpdateSchema.parse(input);
      return this.database.withPrincipal(principal, async (tx) => {
        const result = await this.idempotency.run({
          tx, principal, endpoint: 'finance.accounts.validate', key,
          request: { accountId, validationStatus: parsed.validationStatus, payoutEnabled: parsed.payoutEnabled },
          organizerId: null,
          operation: async () => {
            await tx.$queryRaw`SELECT id FROM payout_accounts WHERE id = ${accountId}::uuid FOR UPDATE`;
            const row = await tx.payoutAccount.findFirst({ where: { id: accountId } });
            if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payout account not found or outside the authorized scope');
            // Payout-habilitating state separation: enable only after the organizer is
            // fully onboarded (status AND onboardingStatus APPROVED).
            if (parsed.payoutEnabled === true) {
              const organizer = await tx.organizer.findFirst({ where: { id: row.organizerId }, select: { status: true, onboardingStatus: true } });
              if (!organizer || organizer.status !== 'APPROVED' || organizer.onboardingStatus !== 'APPROVED') {
                throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, 'ONBOARDING_NOT_APPROVED', 'The organizer must be fully onboarded (APPROVED) before payouts are enabled');
              }
            }
            const before = { validationStatus: row.validationStatus, payoutEnabled: row.payoutEnabled };
            const updated = await tx.payoutAccount.update({
              where: { id: row.id },
              data: {
                ...(parsed.validationStatus !== undefined ? { validationStatus: parsed.validationStatus } : {}),
                ...(parsed.payoutEnabled !== undefined ? { payoutEnabled: parsed.payoutEnabled } : {}),
                updatedBy: principal.id,
                version: { increment: 1 },
              },
            });
            await this.writeHistory(tx, updated.id, 'STATUS_CHANGED', principal.id, before, { validationStatus: updated.validationStatus, payoutEnabled: updated.payoutEnabled });
            await this.audit.record(tx, principal, {
              action: 'finance.accounts.validated', entityType: 'payout_account', entityId: updated.id,
              organizerId: updated.organizerId, before, after: { validationStatus: updated.validationStatus, payoutEnabled: updated.payoutEnabled }, correlationId,
            });
            return { status: HttpStatus.OK, body: this.present(updated) };
          },
        });
        return result.body;
      });
    });
  }

  async history(context: RequestContext, accountId: string): Promise<{ items: PayoutAccountHistoryEntry[] }> {
    const { principal } = context;
    this.authorization.assert(principal, 'finance.accounts.read');
    const visible = this.organizerScopeFor(principal);
    return this.database.withPrincipal(principal, async (tx) => {
      const row = await tx.payoutAccount.findFirst({ where: { id: accountId } });
      if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payout account not found or outside the authorized scope');
      if (!principal.isInternal && !visible.includes(row.organizerId)) {
        throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this account');
      }
      const entries = await tx.payoutAccountHistory.findMany({
        where: { accountId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      return { items: entries.map((entry) => ({
        id: entry.id,
        action: entry.action as PayoutAccountHistoryEntry['action'],
        actorUserId: entry.actorUserId,
        before: (entry.before as Record<string, unknown> | null),
        after: (entry.after as Record<string, unknown> | null),
        createdAt: entry.createdAt.toISOString(),
      })) };
    });
  }

  private present(row: {
    id: string; organizerId: string; beneficiaryName: string; documentType: string;
    documentEncrypted: string; bankType: string; pixKeyEncrypted: string | null;
    bankCode: string | null; bankAccountEncrypted: string | null; bankAccountType: string | null;
    pspAccountId: string | null; validationStatus: string; payoutEnabled: boolean;
    version: number; createdAt: Date; updatedAt: Date;
  }): PayoutAccountPresentation {
    return {
      id: row.id,
      organizerId: row.organizerId,
      beneficiaryName: row.beneficiaryName,
      documentType: row.documentType as 'CPF' | 'CNPJ',
      documentLast4: last4(this.crypto.decrypt(row.documentEncrypted)),
      bankType: row.bankType as 'pix' | 'bank',
      pixKeyLast4: row.pixKeyEncrypted ? last4(this.crypto.decrypt(row.pixKeyEncrypted)) : null,
      bankCode: row.bankCode,
      bankAccountLast4: row.bankAccountEncrypted ? last4(this.crypto.decrypt(row.bankAccountEncrypted)) : null,
      bankAccountType: row.bankAccountType,
      pspAccountId: row.pspAccountId,
      validationStatus: row.validationStatus as PayoutAccountPresentation['validationStatus'],
      payoutEnabled: row.payoutEnabled,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private masked(row: {
    organizerId: string; beneficiaryName: string; documentType: string; bankType: string;
    pspAccountId: string | null; validationStatus: string; payoutEnabled: boolean; version: number;
  }): Record<string, unknown> {
    return {
      organizerId: row.organizerId,
      beneficiaryName: row.beneficiaryName,
      documentType: row.documentType,
      bankType: row.bankType,
      pspAccountId: row.pspAccountId,
      validationStatus: row.validationStatus,
      payoutEnabled: row.payoutEnabled,
      version: row.version,
    };
  }

  private async writeHistory(
    tx: import('@jp2/database').Prisma.TransactionClient,
    accountId: string,
    action: 'CREATED' | 'UPDATED' | 'STATUS_CHANGED' | 'RETIRED',
    actorUserId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ): Promise<void> {
    const data: { accountId: string; action: string; actorUserId: string; before?: ReturnType<typeof toJson>; after?: ReturnType<typeof toJson> } = { accountId, action, actorUserId };
    if (before !== null) data.before = toJson(before);
    if (after !== null) data.after = toJson(after);
    await tx.payoutAccountHistory.create({ data: data as never });
  }

  private resolveOrganizerIdFor(principal: Principal, requested: string | undefined, _mode: 'create'): string {
    const visible = this.organizerScopeFor(principal);
    if (principal.isInternal) {
      if (!requested) throw new ApiException(HttpStatus.BAD_REQUEST, 'ORGANIZER_REQUIRED', 'An organizerId is required to scope finance operations');
      return requested;
    }
    const target = requested ?? visible[0];
    if (!target || !visible.includes(target)) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this account');
    }
    return target;
  }

  private organizerScopeFor(principal: Principal): string[] {
    if (principal.isInternal) return principal.organizerIds;
    const reads = this.authorization.organizerScope(principal, 'finance.accounts.read') ?? [];
    const manages = this.authorization.organizerScope(principal, 'finance.accounts.self.manage') ?? [];
    return [...new Set([...reads, ...manages])];
  }

  private assertAccountScope(principal: Principal, organizerId: string): void {
    if (principal.isInternal) return;
    const visible = this.organizerScopeFor(principal);
    if (!visible.includes(organizerId)) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'ORGANIZER_SCOPE_DENIED', 'Permission denied for this account');
    }
  }
}
