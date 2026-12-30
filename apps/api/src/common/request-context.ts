import type { Request } from 'express';
import type { Principal } from '../identity/principal';

export interface RequestContext {
  correlationId: string;
  principal: Principal;
  /**
   * The raw opaque session credential from the cookie — the same credential
   * the guard validated against the sessions table. It is never stored,
   * logged or echoed; it is passed exactly once, as a function argument, to
   * the SECURITY DEFINER identity functions, which re-validate it against
   * the persisted hash. Never derived from a GUC or caller input.
   */
  sessionToken: string;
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
  const sessionToken = (request.cookies as Record<string, unknown> | undefined)?.jp2_session;
  if (typeof sessionToken !== 'string' || !sessionToken) {
    throw new Error('Authentication guard did not attach a session credential');
  }
  return {
    correlationId: request.correlationId,
    principal: request.principal,
    sessionToken,
    ip: request.ip ?? 'unknown',
    userAgent: request.get('user-agent') ?? null,
  };
}
