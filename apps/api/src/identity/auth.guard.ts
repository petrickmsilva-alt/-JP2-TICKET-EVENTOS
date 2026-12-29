import { HttpStatus, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { homologacaoMasterEmail } from '@jp2/database';
import { ApiException } from '../common/api-exception';
import type { ContextRequest } from '../common/request-context';
import { AuthService } from './auth.service';
import { IS_PUBLIC_KEY } from './public.decorator';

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
    || (method === 'POST' && (normalized === '/marketplace/newsletter/subscribe' || normalized === '/marketplace/newsletter/unsubscribe'))) return 'public';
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
    if (homologacaoMode && request.principal.email !== homologacaoMasterEmail()) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_INVALID', 'Session is not valid for this homologação');
    }
    if (request.principal.mustChangePassword) {
      const normalized = (request.path || '').replace(/^\/api\/v1(?=\/|$)/u, '') || '/';
      if (!isAllowedWhilePasswordChangeRequired(request.method, normalized)) {
        throw new ApiException(
          HttpStatus.FORBIDDEN,
          'PASSWORD_CHANGE_REQUIRED',
          'An initial password change is required before continuing',
        );
      }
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
