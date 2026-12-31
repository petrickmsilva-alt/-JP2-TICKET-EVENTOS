import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  loginSchema, mfaCodeSchema, refreshSchema, registerBuyerSchema, changePasswordSchema,
  passwordRecoveryVerifySchema, passwordRecoveryCompleteSchema,
  type LoginInput, type MfaCodeInput, type RegisterBuyerInput, type ChangePasswordInput,
  type PasswordRecoveryVerifyInput, type PasswordRecoveryCompleteInput,
} from '@jp2/contracts';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { AuthService, type AuthResult } from './auth.service';
import { PasswordRecoveryService } from './password-recovery.service';
import { Public } from './public.decorator';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly recovery: PasswordRecoveryService,
  ) {}

  @Public()
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  register(
    @Body(new ZodPipe(registerBuyerSchema)) input: RegisterBuyerInput,
    @Req() request: ContextRequest,
  ) {
    return this.auth.register(input, {
      correlationId: request.correlationId,
      ip: request.ip ?? 'unknown',
      userAgent: request.get('user-agent') ?? null,
    });
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body(new ZodPipe(loginSchema)) input: LoginInput,
    @Req() request: ContextRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.auth.login(input, {
      correlationId: request.correlationId,
      ip: request.ip ?? 'unknown',
      userAgent: request.get('user-agent') ?? null,
    });
    this.setCookies(response, result);
    return result.session;
  }

  @Public()
  @Post('recovery/verify-mfa')
  @HttpCode(HttpStatus.OK)
  async recoveryVerifyMfa(
    @Body(new ZodPipe(passwordRecoveryVerifySchema)) input: PasswordRecoveryVerifyInput,
    @Req() request: ContextRequest,
  ) {
    const { token, expiresAt } = await this.recovery.verifyMfa(input, {
      correlationId: request.correlationId,
      ip: request.ip ?? 'unknown',
      userAgent: request.get('user-agent') ?? null,
    });
    return { ok: true, token, expiresAt: expiresAt.toISOString() };
  }

  @Public()
  @Post('recovery/complete')
  @HttpCode(HttpStatus.OK)
  async recoveryComplete(
    @Body(new ZodPipe(passwordRecoveryCompleteSchema)) input: PasswordRecoveryCompleteInput,
    @Req() request: ContextRequest,
  ) {
    await this.recovery.complete(input, {
      correlationId: request.correlationId,
      ip: request.ip ?? 'unknown',
      userAgent: request.get('user-agent') ?? null,
    });
    return { recoveryCompleted: true };
  }

  @Get('session')
  session(@Req() request: ContextRequest) {
    return this.auth.session(requireContext(request).principal);
  }

  @Post('session/refresh')
  async refresh(
    @Body(new ZodPipe(refreshSchema)) _input: unknown,
    @Req() request: ContextRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const context = requireContext(request);
    const result = await this.auth.refresh(context.principal, context);
    this.setCookies(response, result);
    return result.session;
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Req() request: ContextRequest, @Res({ passthrough: true }) response: Response): Promise<void> {
    const context = requireContext(request);
    await this.auth.logout(context.principal, context.correlationId);
    this.clearCookies(response);
  }

  @Post('password')
  @HttpCode(HttpStatus.OK)
  async changePassword(
    @Body(new ZodPipe(changePasswordSchema)) input: ChangePasswordInput,
    @Req() request: ContextRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const context = requireContext(request);
    await this.auth.changePassword(context.principal, input, { correlationId: context.correlationId });
    // All sessions under the former credential are now revoked server-side;
    // the client must re-authenticate with the new password.
    this.clearCookies(response);
    return { passwordChanged: true };
  }

  @Post('mfa/enroll')
  enroll(@Req() request: ContextRequest) {
    const context = requireContext(request);
    return this.auth.enroll(context.principal, context.correlationId);
  }

  @Post('mfa/confirm')
  confirm(@Req() request: ContextRequest, @Body(new ZodPipe(mfaCodeSchema)) input: MfaCodeInput) {
    const context = requireContext(request);
    return this.auth.confirmMfa(context.principal, input.code, context.correlationId);
  }

  @Post('mfa/verify')
  verify(@Req() request: ContextRequest, @Body(new ZodPipe(mfaCodeSchema)) input: MfaCodeInput) {
    const context = requireContext(request);
    return this.auth.verifyMfa(context.principal, input.code, context.correlationId);
  }

  private setCookies(response: Response, result: AuthResult): void {
    const secure = process.env.NODE_ENV === 'production';
    const maxAge = Math.max(0, new Date(result.session.expiresAt).getTime() - Date.now());
    response.cookie('jp2_session', result.token, {
      httpOnly: true, secure, sameSite: 'strict', path: '/', maxAge,
    });
    response.cookie('jp2_csrf', result.csrfToken, {
      httpOnly: false, secure, sameSite: 'strict', path: '/', maxAge,
    });
  }

  private clearCookies(response: Response): void {
    const secure = process.env.NODE_ENV === 'production';
    response.clearCookie('jp2_session', { httpOnly: true, secure, sameSite: 'strict', path: '/' });
    response.clearCookie('jp2_csrf', { httpOnly: false, secure, sameSite: 'strict', path: '/' });
  }
}
