import { HttpStatus, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiException } from '../common/api-exception';
import type { ContextRequest } from '../common/request-context';
import { AuthService } from './auth.service';
import { IS_PUBLIC_KEY } from './public.decorator';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService, private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;
    const request = context.switchToHttp().getRequest<ContextRequest>();
    const token = (request.cookies as Record<string, unknown> | undefined)?.jp2_session;
    if (typeof token !== 'string' || !token) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, 'SESSION_REQUIRED', 'Authentication is required');
    }
    request.principal = await this.auth.resolvePrincipal(token);
    return true;
  }
}
