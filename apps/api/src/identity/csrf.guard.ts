import { HttpStatus, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { ApiException } from '../common/api-exception';
import type { ContextRequest } from '../common/request-context';
import { hashToken, safeEqual } from './token';

@Injectable()
export class CsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<ContextRequest>();
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || !request.principal) return true;
    const allowedOrigins = (process.env.APP_ORIGINS ?? process.env.WEB_ORIGIN ?? 'http://localhost:3000')
      .split(',').map((origin) => origin.trim()).filter(Boolean);
    const origin = request.get('origin');
    if (origin && !allowedOrigins.includes(origin)) this.deny('ORIGIN_DENIED', 'Request origin is not allowed');
    const header = request.get('x-csrf-token');
    const cookie = (request.cookies as Record<string, unknown> | undefined)?.jp2_csrf;
    if (!header || typeof cookie !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(header)
      || !safeEqual(header, cookie) || !safeEqual(hashToken(header), request.principal.csrfTokenHash)) {
      this.deny('CSRF_INVALID', 'A valid CSRF token is required');
    }
    return true;
  }

  private deny(code: string, detail: string): never {
    throw new ApiException(HttpStatus.FORBIDDEN, code, detail);
  }
}
