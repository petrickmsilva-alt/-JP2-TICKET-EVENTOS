import { Module } from '@nestjs/common';
import { CrmModule } from '../crm/crm.module';
import { PublicMarketplaceController, MarketplaceController } from './marketplace.controller';
import { PublicMarketplaceService } from './public.service';

@Module({
  imports: [CrmModule],
  controllers: [PublicMarketplaceController, MarketplaceController],
  providers: [PublicMarketplaceService],
  exports: [PublicMarketplaceService],
})
export class PublicModule {}
