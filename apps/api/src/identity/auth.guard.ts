import { HttpStatus, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { demoEmail } from '@jp2/database';
import { ApiException } from '../common/api-exception';
import type { ContextRequest } from '../common/request-context';
import { AuthService } from './auth.service';
import { IS_PUBLIC_KEY } from './public.decorator';

export type DemoRouteClass = 'public' | 'auth' | 'protected';

export function isDemoBusinessWrite(method: string, path: string): boolean {
  const normalized = path.replace(/^\/api\/v1(?=\/|$)/u, '') || '/';
  const auditedDownload = /^\/(?:organizer|event)-documents\/[^/]+\/download\/?$/u.test(normalized);
  return !['GET', 'HEAD', 'OPTIONS'].includes(method) || auditedDownload;
}

export function classifyDemoRoute(method: string, path: string): DemoRouteClass {
  const normalized = path.replace(/^\/api\/v1(?=\/|$)/u, '') || '/';
  if ((method === 'GET' && (normalized === '/health' || normalized === '/health/live'))
    || (method === 'POST' && normalized === '/auth/login')) return 'public';
  if (normalized === '/auth' || normalized.startsWith('/auth/')) return 'auth';
  return 'protected';
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService, private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    const request = context.switchToHttp().getRequest<ContextRequest>();
    const demoMode = process.env.DEMO_MODE === 'true';
    const demoRoute = demoMode ? classifyDemoRoute(request.method, request.path) : null;
    if (isPublic && (!demoMode || demoRoute === 'public')) return true;

    const token = (request.cookies as Record<string, unknown> | undefined)?.jp2_session;
    if (typeof token !== 'string' || !token) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_REQUIRED', 'Authentication is required');
    }
    request.principal = await this.auth.resolvePrincipal(token);
    if (demoMode && request.principal.email !== demoEmail) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_INVALID', 'Session is not valid for this demo');
    }
    if (demoRoute === 'protected' && !request.principal.mfaVerifiedAt) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'MFA_REQUIRED', 'A verified MFA session is required for demo data access');
    }
    if (demoRoute === 'protected' && isDemoBusinessWrite(request.method, request.path)) {
      throw new ApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'REAL_WORKFLOW_LOCKED',
        'The private demo is read-only; real approvals, contracts, document downloads and sales are disabled',
      );
    }
    return true;
  }
}
