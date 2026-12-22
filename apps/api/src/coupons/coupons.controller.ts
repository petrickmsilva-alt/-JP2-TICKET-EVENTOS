import {
  Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Post, Query, Req,
} from '@nestjs/common';
import { z } from 'zod';
import {
  createCouponSchema, couponListQuerySchema, couponLifecycleSchema,
  type CreateCouponInput, type CouponListQuery, type CouponLifecycleInput,
} from '@jp2/contracts';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { requireIdempotencyKey } from '../idempotency/idempotency.service';
import { CouponsService } from './coupons.service';

const uuid = new ZodPipe(z.string().uuid());

@Controller('coupons')
export class CouponsController {
  constructor(private readonly coupons: CouponsService) {}

  @Get()
  list(@Req() request: ContextRequest, @Query(new ZodPipe(couponListQuerySchema)) query: CouponListQuery) {
    return this.coupons.list(requireContext(request), query);
  }

  @Get(':id')
  get(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.coupons.get(requireContext(request), id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @Req() request: ContextRequest,
    @Body(new ZodPipe(createCouponSchema)) input: CreateCouponInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.coupons.create(requireContext(request), input, requireIdempotencyKey(key));
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  deactivate(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(couponLifecycleSchema)) input: CouponLifecycleInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.coupons.setActive(requireContext(request), id, false, input.version, requireIdempotencyKey(key));
  }

  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  activate(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(couponLifecycleSchema)) input: CouponLifecycleInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.coupons.setActive(requireContext(request), id, true, input.version, requireIdempotencyKey(key));
  }
}
