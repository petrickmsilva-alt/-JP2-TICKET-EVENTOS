import { HttpStatus, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { createDatabaseClient, Prisma, type PrismaClient } from '@jp2/database';
import { ApiException } from '../common/api-exception';
import { safeEqual } from '../identity/token';
import type { Principal } from '../identity/principal';

export interface RlsContext {
  userId: string | null;
  isInternal: boolean;
  organizerIds: string[];
}

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly client: PrismaClient;

  constructor() {
    const connectionString = process.env.RUNTIME_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!connectionString) throw new Error('RUNTIME_DATABASE_URL is required');
    if (process.env.NODE_ENV === 'production' && !process.env.RUNTIME_DATABASE_URL) {
      throw new Error('Production API must use RUNTIME_DATABASE_URL, never the migration administrator');
    }
    this.client = createDatabaseClient(connectionString);
  }

  withContext<T>(context: RlsContext, callback: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.user_id', ${context.userId ?? ''}, true)`;
      await tx.$queryRaw`SELECT set_config('app.is_internal', ${context.isInternal ? 'true' : 'false'}, true)`;
      await tx.$queryRaw`SELECT set_config('app.organizer_ids', ${context.organizerIds.join(',')}, true)`;
      return callback(tx);
    }, { timeout: 30_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  withAnonymous<T>(callback: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.withContext({ userId: null, isInternal: false, organizerIds: [] }, callback);
  }

  /** Server-only workload context. Never derive this context from request input. */
  withSystem<T>(callback: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.withContext({ userId: null, isInternal: true, organizerIds: [] }, callback);
  }

  withPrincipal<T>(principal: Principal, callback: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.withContext({
      userId: principal.id,
      isInternal: principal.isInternal,
      organizerIds: principal.organizerIds,
    }, async (tx) => {
      // Lock the session to serialize mutating requests with logout/rotation.
      const sessions = await tx.$queryRaw<Array<{
        refresh_token_hash: string;
        revoked_at: Date | null;
        expires_at: Date;
      }>>`SELECT "refresh_token_hash", "revoked_at", "expires_at"
        FROM "sessions" WHERE "id" = ${principal.sessionId} FOR UPDATE`;
      const session = sessions[0];
      if (!session || session.revoked_at || session.expires_at <= new Date()
        || !safeEqual(session.refresh_token_hash, principal.sessionTokenHash)) {
        throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_INVALID', 'Session is invalid, expired or revoked');
      }
      return callback(tx);
    });
  }

  async checkHealth(): Promise<void> {
    await this.withAnonymous(async (tx) => {
      await tx.$queryRaw`SELECT 1`;
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
  }
}
