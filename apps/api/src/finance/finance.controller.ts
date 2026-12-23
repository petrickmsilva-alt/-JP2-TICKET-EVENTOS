import {
  Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Patch, Post, Query, Req,
} from '@nestjs/common';
import { z } from 'zod';
import {
  balanceQuerySchema, financeLedgerQuerySchema, financeRefundQuerySchema,
  payoutApproveSchema, payoutListQuerySchema, payoutRejectSchema, payoutRequestSchema,
  payoutAccountCreateSchema, payoutAccountUpdateSchema,
  providerConfigCreateSchema, providerConfigUpdateSchema,
  reconciliationQuerySchema,
  refundDecisionSchema, refundRequestSchema,
  type BalanceQuery, type CreatePayoutInput, type CreateRefundRequestInput, type FinanceLedgerQuery,
  type FinanceRefundQuery, type PayoutListQuery, type PayoutRejectInput, type RefundDecisionInput,
  type PayoutAccountCreateInput, type PayoutAccountUpdateInput,
  type ProviderConfigCreateInput, type ProviderConfigUpdateInput,
  type ReconciliationQuery,
} from '@jp2/contracts';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { requireIdempotencyKey } from '../idempotency/idempotency.service';
import { FinanceService } from './finance.service';
import { PayoutService } from './payout.service';
import { PayoutAccountService } from './payout-accounts.service';
import { ProviderConfigService } from './provider-config.service';
import { ReconciliationService } from './reconciliation.service';

const uuid = new ZodPipe(z.string().uuid());

@Controller('finance')
export class FinanceController {
  constructor(
    private readonly finance: FinanceService,
    private readonly payouts: PayoutService,
    private readonly accounts: PayoutAccountService,
    private readonly providers: ProviderConfigService,
    private readonly reconciliation: ReconciliationService,
  ) {}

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

  @Get('balance')
  balance(@Req() request: ContextRequest, @Query(new ZodPipe(balanceQuerySchema)) query: BalanceQuery) {
    return this.payouts.balance(requireContext(request), query);
  }

  @Get('events/:id/report')
  eventReport(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.payouts.eventReport(requireContext(request), id);
  }

  @Get('payouts')
  listPayouts(@Req() request: ContextRequest, @Query(new ZodPipe(payoutListQuerySchema)) query: PayoutListQuery) {
    return this.payouts.list(requireContext(request), query);
  }

  @Get('payouts/:id')
  getPayout(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.payouts.get(requireContext(request), id);
  }

  @Post('payouts')
  @HttpCode(HttpStatus.CREATED)
  createPayout(
    @Req() request: ContextRequest,
    @Body(new ZodPipe(payoutRequestSchema)) input: CreatePayoutInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.payouts.request(requireContext(request), input, requireIdempotencyKey(key));
  }

  @Post('payouts/:id/approve')
  @HttpCode(HttpStatus.OK)
  approvePayout(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(payoutApproveSchema)) _input: Record<string, never>,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.payouts.approve(requireContext(request), id, requireIdempotencyKey(key));
  }

  @Post('payouts/:id/process')
  @HttpCode(HttpStatus.OK)
  processPayout(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(payoutApproveSchema)) _input: Record<string, never>,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.payouts.process(requireContext(request), id, requireIdempotencyKey(key));
  }

  @Post('payouts/:id/mark-paid')
  @HttpCode(HttpStatus.OK)
  markPaidPayout(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(payoutApproveSchema)) _input: Record<string, never>,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.payouts.markPaid(requireContext(request), id, requireIdempotencyKey(key));
  }

  @Post('payouts/:id/reject')
  @HttpCode(HttpStatus.OK)
  rejectPayout(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(payoutRejectSchema)) input: PayoutRejectInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.payouts.reject(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post('payouts/:id/cancel')
  @HttpCode(HttpStatus.OK)
  cancelPayout(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(payoutApproveSchema)) _input: Record<string, never>,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.payouts.cancel(requireContext(request), id, requireIdempotencyKey(key));
  }

  @Get('reconciliation')
  reconciliationReport(@Req() request: ContextRequest, @Query(new ZodPipe(reconciliationQuerySchema)) query: ReconciliationQuery) {
    return this.reconciliation.report(requireContext(request), query);
  }

  @Get('accounts')
  listAccounts(@Req() request: ContextRequest, @Query(new ZodPipe(z.object({ organizerId: z.string().uuid().optional() }).strict())) query: { organizerId?: string }) {
    return this.accounts.list(requireContext(request), query);
  }

  @Get('accounts/:id')
  getAccount(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.accounts.get(requireContext(request), id);
  }

  @Get('accounts/:id/history')
  getAccountHistory(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.accounts.history(requireContext(request), id);
  }

  @Post('accounts')
  @HttpCode(HttpStatus.CREATED)
  createAccount(
    @Req() request: ContextRequest,
    @Body(new ZodPipe(payoutAccountCreateSchema)) input: PayoutAccountCreateInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.accounts.create(requireContext(request), input, requireIdempotencyKey(key));
  }

  @Patch('accounts/:id')
  @HttpCode(HttpStatus.OK)
  updateAccount(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(payoutAccountUpdateSchema)) input: PayoutAccountUpdateInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.accounts.update(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post('accounts/:id/validate')
  @HttpCode(HttpStatus.OK)
  validateAccount(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(payoutAccountUpdateSchema)) input: PayoutAccountUpdateInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.accounts.validate(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Get('provider-configs')
  listProviderConfigs(@Req() request: ContextRequest) {
    return this.providers.list(requireContext(request));
  }

  @Get('provider-configs/:id')
  getProviderConfig(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.providers.get(requireContext(request), id);
  }

  @Post('provider-configs')
  @HttpCode(HttpStatus.CREATED)
  createProviderConfig(
    @Req() request: ContextRequest,
    @Body(new ZodPipe(providerConfigCreateSchema)) input: ProviderConfigCreateInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.providers.create(requireContext(request), input, requireIdempotencyKey(key));
  }

  @Patch('provider-configs/:id')
  @HttpCode(HttpStatus.OK)
  updateProviderConfig(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(providerConfigUpdateSchema)) input: ProviderConfigUpdateInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.providers.update(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post('provider-configs/:id/verify')
  @HttpCode(HttpStatus.OK)
  verifyProviderConfig(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
  ) {
    return this.providers.verify(requireContext(request), id);
  }
}
