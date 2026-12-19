import { createHash } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@jp2/database';
import { ApiException } from '../common/api-exception';
import type { Principal } from '../identity/principal';

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(',')}}`;
}

export function requestHash(value: unknown): string {
  return createHash('sha256').update(canonicalize(value), 'utf8').digest('hex');
}

export function requireIdempotencyKey(value: string | undefined): string {
  if (!value || !/^[A-Za-z0-9._~-]{8,128}$/u.test(value)) {
    throw new ApiException(HttpStatus.BAD_REQUEST, 'IDEMPOTENCY_KEY_REQUIRED', 'A valid Idempotency-Key header is required');
  }
  return value;
}

@Injectable()
export class IdempotencyService {
  async run<T extends object>(options: {
    tx: Prisma.TransactionClient;
    principal: Principal;
    endpoint: string;
    key: string;
    organizerId?: string | null;
    request: unknown;
    operation: () => Promise<{ status: number; body: T }>;
  }): Promise<{ status: number; body: T; replayed: boolean }> {
    const { tx, principal, endpoint, key, operation } = options;
    const organizerId = options.organizerId ?? null;
    const hash = requestHash(options.request);
    const lockKey = `${principal.id}:${organizerId ?? 'global'}:${endpoint}:${key}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey})::bigint)`;
    const existing = await tx.idempotencyKey.findFirst({
      where: { principalId: principal.id, organizerId, endpoint, key },
    });
    if (existing) {
      if (existing.requestHash !== hash) {
        throw new ApiException(HttpStatus.CONFLICT, 'IDEMPOTENCY_PAYLOAD_MISMATCH', 'Idempotency key was already used with a different payload');
      }
      if (existing.status !== 'COMPLETED' || existing.responseStatus === null || existing.responseBody === null) {
        throw new ApiException(HttpStatus.CONFLICT, 'IDEMPOTENCY_IN_PROGRESS', 'The original request is still in progress or did not complete');
      }
      return { status: existing.responseStatus, body: existing.responseBody as T, replayed: true };
    }

    const created = await tx.idempotencyKey.create({ data: {
      principalId: principal.id, organizerId, endpoint, key, requestHash: hash,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    } });

    const result = await operation();
    await tx.idempotencyKey.update({
      where: { id: created.id },
      data: {
        status: 'COMPLETED', responseStatus: result.status,
        responseBody: result.body as unknown as Prisma.InputJsonValue,
      },
    });
    return { ...result, replayed: false };
  }
}
