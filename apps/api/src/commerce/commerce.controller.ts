import {
  Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Post, Query, Req,
} from '@nestjs/common';
import {
  checkinCredentialSchema, checkinLogsQuerySchema, createOrderSchema, orderListQuerySchema,
  type CheckinCredentialInput, type CheckinLogsQueryInput, type CreateOrderInput, type OrderListQuery,
} from '@jp2/contracts';
import { z } from 'zod';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { requireIdempotencyKey } from '../idempotency/idempotency.service';
import { Public } from '../identity/public.decorator';
import { CheckinService } from './checkin.service';
import { CheckoutService } from './checkout.service';
import { OrderService } from './order.service';
import { PaymentService } from './payment.service';
import { TicketService } from './ticket.service';
import { WebhookService } from './webhook.service';

const uuid = new ZodPipe(z.string().uuid());
const checkinLogsQuery = new ZodPipe(checkinLogsQuerySchema);
const checkinStatsQuery = new ZodPipe(z.object({ eventId: z.string().uuid() }).strict());
const ticketQuery = new ZodPipe(z.object({ orderId: z.string().uuid().optional() }).strict());

@Controller('orders')
export class OrdersController {
  constructor(
    private readonly checkout: CheckoutService,
    private readonly orders: OrderService,
    private readonly payments: PaymentService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @Req() request: ContextRequest,
    @Body(new ZodPipe(createOrderSchema)) input: CreateOrderInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const context = requireContext(request);
    return this.checkout.create(context.principal, input, requireIdempotencyKey(key), context.correlationId);
  }

  @Get()
  list(@Req() request: ContextRequest, @Query(new ZodPipe(orderListQuerySchema)) query: OrderListQuery) {
    return this.orders.list(requireContext(request).principal, query);
  }

  @Get(':id')
  get(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.orders.get(requireContext(request).principal, id);
  }

  @Get(':id/pix')
  pix(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.orders.pix(requireContext(request).principal, id);
  }

  @Post(':id/refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    const context = requireContext(request);
    const reconciliation = await this.payments.refreshForBuyer(context.principal, id, context.correlationId);
    return { reconciliation, order: await this.orders.get(context.principal, id) };
  }

  @Post(':id/reconcile')
  @HttpCode(HttpStatus.OK)
  async reconcile(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    const context = requireContext(request);
    const reconciliation = await this.payments.reconcileAsStaff(context.principal, id, context.correlationId);
    return { reconciliation, order: await this.orders.get(context.principal, id) };
  }
}

@Controller('tickets')
export class TicketsController {
  constructor(private readonly tickets: TicketService) {}

  @Get()
  list(@Req() request: ContextRequest, @Query(ticketQuery) query: { orderId?: string }) {
    return this.tickets.listOwn(requireContext(request).principal, query.orderId);
  }

  @Get(':id/credential')
  credential(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.tickets.credential(requireContext(request).principal, id);
  }
}

@Controller('checkin')
export class CheckinController {
  constructor(private readonly checkin: CheckinService) {}

  @Post('validate')
  @HttpCode(HttpStatus.OK)
  validate(@Req() request: ContextRequest, @Body(new ZodPipe(checkinCredentialSchema)) input: CheckinCredentialInput) {
    const context = requireContext(request);
    return this.checkin.validate(context.principal, input.credential, context.correlationId, context.ip);
  }

  @Get('logs')
  logs(@Req() request: ContextRequest, @Query(checkinLogsQuery) query: CheckinLogsQueryInput) {
    const context = requireContext(request);
    return this.checkin.listLogs(context.principal, query);
  }

  @Get('stats')
  stats(@Req() request: ContextRequest, @Query(checkinStatsQuery) query: { eventId: string }) {
    const context = requireContext(request);
    return this.checkin.stats(context.principal, query.eventId);
  }
}

@Controller('webhooks/mercado-pago')
export class MercadoPagoWebhookController {
  constructor(private readonly webhooks: WebhookService) {}

  @Public()
  @Post()
  @HttpCode(HttpStatus.OK)
  handle(@Req() request: ContextRequest) {
    return this.webhooks.handleMercadoPago(
      request.rawBody,
      request.headers,
      request.originalUrl,
      request.correlationId,
    );
  }
}
