import { Module } from '@nestjs/common';
import { MarketingController, PublicMarketingController } from './marketing.controller';
import { MarketingService } from './marketing.service';
import { AuditService } from '../audit/audit.service';

@Module({
  controllers: [PublicMarketingController, MarketingController],
  providers: [MarketingService, AuditService],
})
export class MarketingModule {}
