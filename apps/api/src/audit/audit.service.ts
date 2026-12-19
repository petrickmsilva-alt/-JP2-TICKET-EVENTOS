import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@jp2/database';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import type { Principal } from '../identity/principal';

export interface AuditInput {
  action: string;
  entityType: string;
  entityId?: string | null;
  organizerId?: string | null;
  before?: unknown;
  after?: unknown;
  correlationId: string;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger('AuditService');

  constructor(private readonly database: DatabaseService) {}

  async record(tx: Prisma.TransactionClient, principal: Principal, input: AuditInput): Promise<void> {
    // Audit SELECT is internal-only. Prisma create() adds RETURNING, which would
    // require SELECT RLS even for a valid organizer/login INSERT. Use INSERT only.
    const before = input.before === undefined || input.before === null
      ? Prisma.sql`NULL` : Prisma.sql`${JSON.stringify(input.before)}::jsonb`;
    const after = input.after === undefined || input.after === null
      ? Prisma.sql`NULL` : Prisma.sql`${JSON.stringify(input.after)}::jsonb`;
    await tx.$executeRaw`
      INSERT INTO "audit_logs" (
        "id", "actor_user_id", "organizer_id", "action", "entity_type", "entity_id",
        "before", "after", "correlation_id"
      ) VALUES (
        gen_random_uuid(), ${principal.id}, ${input.organizerId ?? null}, ${input.action},
        ${input.entityType}, ${input.entityId ?? null}, ${before}, ${after}, ${input.correlationId}
      )`;
  }

  async captureDenial<T>(principal: Principal, input: AuditInput, operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof ApiException && error.getStatus() === 403) await this.recordDenial(principal, input);
      throw error;
    }
  }

  /** Denials happen in a separate transaction so the rejected business change rolls back but the security fact remains. */
  async recordDenial(principal: Principal, input: AuditInput): Promise<void> {
    try {
      await this.database.withPrincipal(principal, (tx) => this.record(tx, principal, {
        ...input, action: `${input.action}.denied`,
      }));
    } catch (error) {
      this.logger.error(JSON.stringify({
        event: 'audit.denial_record_failed', correlationId: input.correlationId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      }));
    }
  }
}
