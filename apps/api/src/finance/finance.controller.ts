import {
  Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Post, Query, Req,
} from '@nestjs/common';
import { z } from 'zod';
import {
  financeLedgerQuerySchema, financeRefundQuerySchema, refundDecisionSchema, refundRequestSchema,
  type CreateRefundRequestInput, type FinanceLedgerQuery, type FinanceRefundQuery, type RefundDecisionInput,
} from '@jp2/contracts';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { requireIdempotencyKey } from '../idempotency/idempotency.service';
import { FinanceService } from './finance.service';

const uuid = new ZodPipe(z.string().uuid());

@Controller('finance')
export class FinanceController {
  constructor(private readonly finance: FinanceService) {}

  @Get('summary')
  summary(@Req() request: ContextRequest) {
    return this.finance.summary(requireContext(request));
  }

  @Get('ledger')
  listLedger(@Req() request: ContextRequest, @Query(new ZodPipe(financeLedgerQuerySchema)) query: FinanceLedgerQuery) {
    return this.finance.listLedger(requireContext(request), query);
  }

  @Get('ledger/:id')
  getLedger(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.finance.getLedgerEntry(requireContext(request), id);
  }

  @Get('refunds')
  listRefunds(@Req() request: ContextRequest, @Query(new ZodPipe(financeRefundQuerySchema)) query: FinanceRefundQuery) {
    return this.finance.listRefunds(requireContext(request), query);
  }

  @Get('refunds/:id')
  getRefund(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.finance.getRefund(requireContext(request), id);
  }

  @Post('refunds')
  @HttpCode(HttpStatus.CREATED)
  requestRefund(
    @Req() request: ContextRequest,
    @Body(new ZodPipe(refundRequestSchema)) input: CreateRefundRequestInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.finance.requestRefund(requireContext(request), input, requireIdempotencyKey(key));
  }

  @Post('refunds/:id/decision')
  @HttpCode(HttpStatus.OK)
  decideRefund(
    @Req() request: ContextRequest,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(refundDecisionSchema)) input: RefundDecisionInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.finance.decideRefund(requireContext(request), id, input, requireIdempotencyKey(key));
  }
}
