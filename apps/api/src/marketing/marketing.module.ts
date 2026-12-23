import { Module } from '@nestjs/common';
import { MarketingController, PublicMarketingController } from './marketing.controller';
import { MarketingService } from './marketing.service';

@Module({
  controllers: [PublicMarketingController, MarketingController],
  providers: [MarketingService],
})
export class MarketingModule {}
