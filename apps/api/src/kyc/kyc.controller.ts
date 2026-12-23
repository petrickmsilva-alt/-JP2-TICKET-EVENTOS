import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Patch, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import {
  kycProviderCreateSchema,
  kycProviderUpdateSchema,
  liveActivationSchema,
  kycCaseReviewSchema,
} from '@jp2/contracts';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { requireIdempotencyKey } from '../idempotency/idempotency.service';
import { KycService } from './kyc.service';

const uuid = new ZodPipe(z.string().uuid());

@Controller()
export class KycController {
  constructor(private readonly kyc: KycService) {}

  /* ---------- Provedores KYC (somente interno) ---------- */

  @Get('kyc/providers')
  listProviders(@Req() request: ContextRequest) {
    return this.kyc.listProviders(requireContext(request));
  }

  @Post('kyc/providers')
  @HttpCode(HttpStatus.CREATED)
  createProvider(
    @Req() request: ContextRequest,
    @Body(new ZodPipe(kycProviderCreateSchema)) input: { providerCode: string; environment: 'test' | 'live'; enabled?: boolean; webhookSecret?: string },
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.kyc.createProvider(requireContext(request), input, requireIdempotencyKey(key));
  }

  @Patch('kyc/providers/:id')
  @HttpCode(HttpStatus.OK)
  updateProvider(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(kycProviderUpdateSchema)) input: { enabled?: boolean; webhookSecret?: string; version: number },
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.kyc.updateProvider(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post('kyc/providers/:id/verify')
  @HttpCode(HttpStatus.OK)
  verifyProvider(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.kyc.verifyProvider(requireContext(request), id);
  }

  @Post('kyc/providers/:id/activate-live')
  @HttpCode(HttpStatus.OK)
  activateLive(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(liveActivationSchema)) input: { reason: string; version: number },
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.kyc.activateLive(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  /* ---------- Casos KYC ---------- */

  @Get('organizers/:id/kyc')
  listCases(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.kyc.listCases(requireContext(request), id);
  }

  @Post('organizers/:id/kyc/start')
  @HttpCode(HttpStatus.CREATED)
  startCase(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.kyc.startCase(requireContext(request), id, requireIdempotencyKey(key));
  }

  @Post('organizers/:id/kyc/simulate/:caseId')
  @HttpCode(HttpStatus.OK)
  simulate(
    @Req() request: ContextRequest, @Param('id', uuid) id: string, @Param('caseId', uuid) caseId: string,
    @Body() input: unknown,
  ) {
    return this.kyc.simulateOutcome(requireContext(request), id, caseId, input);
  }

  @Post('organizers/:id/kyc/cases/:caseId/review')
  @HttpCode(HttpStatus.OK)
  reviewCase(
    @Req() request: ContextRequest, @Param('id', uuid) id: string, @Param('caseId', uuid) caseId: string,
    @Body(new ZodPipe(kycCaseReviewSchema)) input: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.kyc.reviewCase(requireContext(request), id, caseId, input, requireIdempotencyKey(key));
  }
}
