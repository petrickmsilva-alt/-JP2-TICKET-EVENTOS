import { Global, Module } from '@nestjs/common';
import { AuthorizationService } from './authorization.service';
import { AuthService } from './auth.service';
import { PasswordRecoveryService } from './password-recovery.service';
import { AuthController } from './auth.controller';
import { RateLimitService } from '../rate-limit/rate-limit.service';

@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthService, PasswordRecoveryService, AuthorizationService, RateLimitService],
  exports: [AuthService, AuthorizationService, RateLimitService],
})
export class IdentityModule {}
