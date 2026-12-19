import { Module } from '@nestjs/common';
import { CheckinService } from './checkin.service';
import { CheckoutService } from './checkout.service';
import {
  CheckinController, MercadoPagoWebhookController, OrdersController, TicketsController,
} from './commerce.controller';
import { CommerceCryptoService } from './crypto.service';
import { MercadoPagoClient } from './mercado-pago.client';
import { OrderService } from './order.service';
import { PaymentService } from './payment.service';
import { ReconciliationWorker } from './reconciliation.worker';
import { TicketService } from './ticket.service';
import { WebhookService } from './webhook.service';

@Module({
  controllers: [OrdersController, TicketsController, CheckinController, MercadoPagoWebhookController],
  providers: [
    CommerceCryptoService, MercadoPagoClient, CheckoutService, OrderService, PaymentService,
    TicketService, CheckinService, WebhookService, ReconciliationWorker,
  ],
})
export class CommerceModule {}
