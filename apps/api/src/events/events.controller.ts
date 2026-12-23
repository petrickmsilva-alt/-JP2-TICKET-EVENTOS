import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import {
  createEventSchema, eventBatchPriceUpdateSchema, eventDecisionSchema, eventListQuerySchema, eventSuspendSchema,
  publicEventListQuerySchema, updateEventSchema,
  type CreateEventInput, type EventBatchPriceUpdateInput, type EventDecisionInput, type EventSuspendInput, type PublicEventListQuery,
  type UpdateEventInput,
} from '@jp2/contracts';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { requireIdempotencyKey } from '../idempotency/idempotency.service';
import { Public } from '../identity/public.decorator';
import { EventsService } from './events.service';

const uuid = new ZodPipe(z.string().uuid());

@Controller('events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Get()
  list(@Req() request: ContextRequest, @Query(new ZodPipe(eventListQuerySchema)) query: z.infer<typeof eventListQuerySchema>) {
    return this.events.list(requireContext(request), query);
  }

  @Get(':id')
  get(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.events.get(requireContext(request), id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @Req() request: ContextRequest, @Body(new ZodPipe(createEventSchema)) input: CreateEventInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.events.create(requireContext(request), input, requireIdempotencyKey(key));
  }

  @Patch(':id/batches/:batchId')
  updateBatchPrice(
    @Req() request: ContextRequest, @Param('id', uuid) id: string, @Param('batchId', uuid) batchId: string,
    @Body(new ZodPipe(eventBatchPriceUpdateSchema)) input: EventBatchPriceUpdateInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.events.updateBatchPrice(requireContext(request), id, batchId, input, requireIdempotencyKey(key));
  }

  @Patch(':id')
  update(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(updateEventSchema)) input: UpdateEventInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.events.update(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/submit')
  @HttpCode(HttpStatus.OK)
  submit(@Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(eventDecisionSchema)) input: EventDecisionInput,
    @Headers('idempotency-key') key: string | undefined) {
    return this.events.submit(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  approve(@Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(eventDecisionSchema)) input: EventDecisionInput,
    @Headers('idempotency-key') key: string | undefined) {
    return this.events.approve(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  reject(@Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(eventDecisionSchema)) input: EventDecisionInput,
    @Headers('idempotency-key') key: string | undefined) {
    return this.events.reject(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  publish(@Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(eventDecisionSchema)) input: EventDecisionInput,
    @Headers('idempotency-key') key: string | undefined) {
    return this.events.publish(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/suspend')
  @HttpCode(HttpStatus.OK)
  suspend(@Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(eventSuspendSchema)) input: EventSuspendInput,
    @Headers('idempotency-key') key: string | undefined) {
    return this.events.suspend(requireContext(request), id, input, requireIdempotencyKey(key));
  }
}

@Controller('public/events')
export class PublicEventsController {
  constructor(private readonly events: EventsService) {}

  @Public()
  @Get()
  list(@Query(new ZodPipe(publicEventListQuerySchema)) query: PublicEventListQuery) {
    return this.events.publicList(query);
  }

  @Public()
  @Get(':slug/checkout')
  checkout(@Param('slug', new ZodPipe(z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).max(120))) slug: string) {
    return this.events.publicCheckoutGet(slug);
  }

  @Public()
  @Get(':slug')
  get(@Param('slug', new ZodPipe(z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).max(120))) slug: string) {
    return this.events.publicGet(slug);
  }
}
