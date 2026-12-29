import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuditModule } from './audit/audit.module';
import { CommerceModule } from './commerce/commerce.module';
import { CouponsModule } from './coupons/coupons.module';
import { ProblemFilter } from './common/problem.filter';
import { DatabaseModule } from './database/database.module';
import { DocumentsModule } from './documents/documents.module';
import { EventsModule } from './events/events.module';
import { OrganizersModule } from './organizers/organizers.module';
import { HealthController } from './health.controller';
import { IdempotencyModule } from './idempotency/idempotency.module';
import { AuthGuard } from './identity/auth.guard';
import { CsrfGuard } from './identity/csrf.guard';
import { IdentityModule } from './identity/identity.module';
import { FinanceModule } from './finance/finance.module';
import { MarketingModule } from './marketing/marketing.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { KycModule } from './kyc/kyc.module';
import { PublicModule } from './public/public.module';
import { CrmModule } from './crm/crm.module';
import { TeamModule } from './team/team.module';

@Module({
  imports: [DatabaseModule, IdempotencyModule, IdentityModule, AuditModule, DocumentsModule, OrganizersModule, EventsModule, CommerceModule, CouponsModule, FinanceModule, MarketingModule, OnboardingModule, KycModule, PublicModule, CrmModule, TeamModule],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: ProblemFilter },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
  ],
})
export class AppModule {}
