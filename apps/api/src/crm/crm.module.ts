import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { IdentityModule } from '../identity/identity.module';
import { CrmController } from './crm.controller';
import { CrmService } from './crm.service';
import { EventNearSweepWorker } from './event-near.worker';

@Module({
  imports: [AuditModule, IdentityModule],
  controllers: [CrmController],
  providers: [CrmService, EventNearSweepWorker],
  exports: [CrmService],
})
export class CrmModule {}
