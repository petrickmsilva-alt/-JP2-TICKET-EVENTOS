import { Module } from '@nestjs/common';
import { CrmModule } from '../crm/crm.module';
import { EventsController, PublicEventsController } from './events.controller';
import { EventsService } from './events.service';

@Module({ imports: [CrmModule], controllers: [EventsController, PublicEventsController], providers: [EventsService] })
export class EventsModule {}
