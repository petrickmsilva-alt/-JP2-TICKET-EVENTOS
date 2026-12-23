import { Module } from '@nestjs/common';
import { KycController } from './kyc.controller';
import { KycWebhookController } from './kyc-webhook.controller';
import { KycService } from './kyc.service';
import { KycAdapterRegistry } from './kyc-adapter';

@Module({
  controllers: [KycController, KycWebhookController],
  providers: [KycService, KycAdapterRegistry],
  exports: [KycService],
})
export class KycModule {}
