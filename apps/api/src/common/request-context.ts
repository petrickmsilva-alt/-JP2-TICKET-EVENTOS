import type { Request } from 'express';
import type { Principal } from '../identity/principal';

export interface RequestContext {
  correlationId: string;
  principal: Principal;
  ip: string;
  userAgent: string | null;
}

export interface ContextRequest extends Request {
  correlationId: string;
  principal?: Principal;
  rawBody?: Buffer;
}

export function requireContext(request: ContextRequest): RequestContext {
  if (!request.principal) throw new Error('Authentication guard did not attach a principal');
  return {
    correlationId: request.correlationId,
    principal: request.principal,
    ip: request.ip ?? 'unknown',
    userAgent: request.get('user-agent') ?? null,
  };
}
