import { HttpStatus, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiException } from '../common/api-exception';
import { hasGlobalMasterAdminGrant } from './master-authorization';
import type { ContextRequest } from '../common/request-context';
import { AuthService } from './auth.service';
import { IS_PUBLIC_KEY } from './public.decorator';
import type { Principal } from './principal';

export type HomologacaoRouteClass = 'public' | 'auth' | 'protected';

export function isHomologacaoBusinessWrite(method: string, path: string): boolean {
  const normalized = path.replace(/^\/api\/v1(?=\/|$)/u, '') || '/';
  const auditedDownload = /^\/(?:organizer|event)-documents\/[^/]+\/download\/?$/u.test(normalized);
  return !['GET', 'HEAD', 'OPTIONS'].includes(method) || auditedDownload;
}

const allowedRoutesWhilePasswordChangeRequired = new Set([
  'GET /auth/session',
  'POST /auth/password',
  'POST /auth/logout',
  'POST /auth/session/refresh',
  'POST /auth/mfa/enroll',
  'POST /auth/mfa/confirm',
  'POST /auth/mfa/verify',
]);

function isAllowedWhilePasswordChangeRequired(method: string, normalizedPath: string): boolean {
  return allowedRoutesWhilePasswordChangeRequired.has(`${method} ${normalizedPath}`);
}

/**
 * The only routes a privileged user may reach before MFA is verified: the
 * session bootstrap and the MFA enrollment/verification flow. Everything else
 * is blocked — the gate is server-side, not a client-side screen.
 */
const allowedRoutesWhileMfaRequired = new Set([
  'GET /auth/session',
  'POST /auth/session/refresh',
  'POST /auth/logout',
  'POST /auth/mfa/enroll',
  'POST /auth/mfa/confirm',
  'POST /auth/mfa/verify',
]);

function isAllowedWhileMfaRequired(method: string, normalizedPath: string): boolean {
  return allowedRoutesWhileMfaRequired.has(`${method} ${normalizedPath}`);
}

/** MASTER_ADMIN and INTERNAL_OPERATOR hold admin access and must carry verified MFA. */
export function isPrivilegedPrincipal(principal: Principal): boolean {
  const profiles = principal.profileTypes ?? [];
  return profiles.some((profile) => profile === 'MASTER_ADMIN' || profile === 'INTERNAL_OPERATOR');
}

export function classifyHomologacaoRoute(method: string, path: string): HomologacaoRouteClass {
  const normalized = path.replace(/^\/api\/v1(?=\/|$)/u, '') || '/';
  if ((method === 'GET' && (normalized === '/health' || normalized === '/health/live'))
    || (method === 'POST' && normalized === '/auth/login')
    // Public storefront reads (event detail, checkout, catalog) stay public in homologação too.
    || (method === 'GET' && normalized.startsWith('/public/events/'))
    || (method === 'GET' && normalized === '/public/events')
    // Public storefront beacon: anonymized campaign visits, never business data.
    || (method === 'POST' && normalized === '/public/marketing/visits')
    // Public storefront marketplace reads (catalog, cities, categories, organizer page).
    || (method === 'GET' && (normalized === '/public/marketplace' || normalized.startsWith('/public/marketplace/')))
    // Public storefront newsletter consent flow (never business data).
    || (method === 'POST' && (normalized === '/marketplace/newsletter/subscribe' || normalized === '/marketplace/newsletter/unsubscribe'))
    // Team invite acceptance — the invite token IS the credential; the route
    // stays public in homologação mode so invited sócios can activate their
    // account. Only the public accept endpoint is public; the admin team
    // routes (/team/invites, /team/members, …) remain protected.
    || (method === 'POST' && normalized === '/team/accept')
    // Password recovery — the MFA-verified credential is the ONLY
    // authorization; the route stays public so the admin can recover a
    // forgotten password without a session, but the credential is never
    // readable from the UI and nothing here grants access by itself.
    || (method === 'POST' && (normalized === '/auth/recovery/verify-mfa' || normalized === '/auth/recovery/complete'))) return 'public';
  if (normalized === '/auth' || normalized.startsWith('/auth/')) return 'auth';
  return 'protected';
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService, private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    const request = context.switchToHttp().getRequest<ContextRequest>();
    const homologacaoMode = process.env.HOMOLOGACAO_MODE === 'true';
    const homologacaoRoute = homologacaoMode ? classifyHomologacaoRoute(request.method, request.path) : null;
    if (isPublic && (!homologacaoMode || homologacaoRoute === 'public')) return true;

    const token = (request.cookies as Record<string, unknown> | undefined)?.jp2_session;
    if (typeof token !== 'string' || !token) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_REQUIRED', 'Authentication is required');
    }
    request.principal = await this.auth.resolvePrincipal(token);
    // Homologação: the session is only valid for a principal grounded in the
    // live, active, GLOBAL MASTER_ADMIN grant — never an email configured as
    // an environment variable. A stale session whose grant was revoked, or a
    // session for a common user, is rejected here.
    if (homologacaoMode && !hasGlobalMasterAdminGrant(request.principal.roles ?? [])) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_INVALID', 'Session is not valid for this homologação');
    }
    const normalizedPath = (request.path || '').replace(/^\/api\/v1(?=\/|$)/u, '') || '/';
    if (request.principal.mustChangePassword) {
      if (!isAllowedWhilePasswordChangeRequired(request.method, normalizedPath)) {
        throw new ApiException(
          HttpStatus.FORBIDDEN,
          'PASSWORD_CHANGE_REQUIRED',
          'An initial password change is required before continuing',
        );
      }
    }
    // A privileged principal (Diretor or sócio) must complete MFA before any
    // admin route is reachable. This is the server-side gate — the client
    // renders the same screen, but no request may proceed past the server
    // without a verified MFA session. While an initial password change is
    // still pending, the forced-change gate above already quarantines the
    // account (password change is the very step that unlocks it), so the MFA
    // gate does not stack on top of it.
    if (!request.principal.mustChangePassword
      && isPrivilegedPrincipal(request.principal) && !request.principal.mfaVerifiedAt
      && !isAllowedWhileMfaRequired(request.method, normalizedPath)) {
      throw new ApiException(
        HttpStatus.FORBIDDEN,
        'MFA_REQUIRED',
        'An MFA-verified session is required before continuing',
      );
    }
    if (homologacaoRoute === 'protected' && !request.principal.mfaVerifiedAt) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'MFA_REQUIRED', 'A verified MFA session is required for homologação data access');
    }
    if (homologacaoRoute === 'protected' && isHomologacaoBusinessWrite(request.method, request.path)) {
      throw new ApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'REAL_WORKFLOW_LOCKED',
        'The homologação is read-only; real approvals, contracts, document downloads and sales are disabled',
      );
    }
    return true;
  }
}
