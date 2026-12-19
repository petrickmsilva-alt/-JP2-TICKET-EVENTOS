import { HttpStatus } from '@nestjs/common';
import { ApiException } from './api-exception';

export function notFound(): never {
  throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Resource not found or outside the authorized scope');
}

export function forbidden(code: string, detail: string): never {
  throw new ApiException(HttpStatus.FORBIDDEN, code, detail);
}

export function conflict(code: string, detail: string): never {
  throw new ApiException(HttpStatus.CONFLICT, code, detail);
}

export function unprocessable(code: string, detail: string): never {
  throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, code, detail);
}

export function assertFictitiousWorkflow(): void {
  if (process.env.NODE_ENV === 'production' || process.env.ENABLE_REAL_APPROVALS === 'true') {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'REAL_WORKFLOW_LOCKED', 'Real approvals and contracts are locked until gates G2/G3 and production approval');
  }
}

export function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export function safeInteger(value: bigint): number {
  const converted = Number(value);
  if (!Number.isSafeInteger(converted)) throw new Error('Database integer exceeds the API safe range');
  return converted;
}
