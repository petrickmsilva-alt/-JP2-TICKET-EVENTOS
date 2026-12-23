import { Module } from '@nestjs/common';
import { CrmModule } from '../crm/crm.module';
import { FinanceController } from './finance.controller';
import { PayoutWebhookController } from './payout-webhook.controller';
import { FinanceService } from './finance.service';
import { PayoutService } from './payout.service';
import { PayoutAccountService } from './payout-accounts.service';
import { ProviderConfigService } from './provider-config.service';
import { ReconciliationService } from './reconciliation.service';
import { PayoutWebhookService } from './payout-webhook.service';

@Module({
  imports: [CrmModule],
  controllers: [FinanceController, PayoutWebhookController],
  providers: [
    FinanceService,
    PayoutService,
    PayoutAccountService,
    ProviderConfigService,
    ReconciliationService,
    PayoutWebhookService,
  ],
  exports: [PayoutService],
})
export class FinanceModule {}
