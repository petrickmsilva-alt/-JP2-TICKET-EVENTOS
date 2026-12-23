import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import {
  blockSchema, correctionRequestCreateSchema, correctionReviewSchema,
  onboardingDecisionSchema, updateRegistrationSchema, unblockSchema,
  type CorrectionRequestCreateInput, type CorrectionReviewInput, type UpdateRegistrationInput,
} from '@jp2/contracts';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { requireIdempotencyKey } from '../idempotency/idempotency.service';
import { ONBOARDING_STATUSES } from '@jp2/contracts';
import { OnboardingService } from './onboarding.service';

const uuid = new ZodPipe(z.string().uuid());
const uuidParam = new ZodPipe(z.string().uuid());

const queueSchema = z.object({
  status: z.enum(ONBOARDING_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

@Controller('organizers')
export class OnboardingController {
  constructor(private readonly onboarding: OnboardingService) {}

  @Get('onboarding/queue')
  queue(@Req() request: ContextRequest, @Query(new ZodPipe(queueSchema)) query: z.infer<typeof queueSchema>) {
    return this.onboarding.queue(requireContext(request), query);
  }

  @Get(':id/onboarding')
  detail(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.onboarding.detail(requireContext(request), id);
  }

  @Get(':id/onboarding/history')
  history(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.onboarding.history(requireContext(request), id);
  }

  @Post(':id/onboarding/register')
  @HttpCode(HttpStatus.OK)
  register(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(updateRegistrationSchema)) input: UpdateRegistrationInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.onboarding.register(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/onboarding/approve')
  @HttpCode(HttpStatus.OK)
  approve(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(onboardingDecisionSchema)) input: { note?: string; version: number },
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.onboarding.approve(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/onboarding/reject')
  @HttpCode(HttpStatus.OK)
  reject(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(onboardingDecisionSchema)) input: { note?: string; version: number },
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.onboarding.reject(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/onboarding/complement')
  @HttpCode(HttpStatus.OK)
  complement(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(onboardingDecisionSchema)) input: { note?: string; version: number },
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.onboarding.requestComplement(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/onboarding/block')
  @HttpCode(HttpStatus.OK)
  block(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(blockSchema)) input: { reason: string; version: number },
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.onboarding.block(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/onboarding/unblock')
  @HttpCode(HttpStatus.OK)
  unblock(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(unblockSchema)) input: { reason?: string; version: number },
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.onboarding.unblock(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/onboarding/corrections')
  @HttpCode(HttpStatus.CREATED)
  corrections(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(correctionRequestCreateSchema)) input: CorrectionRequestCreateInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.onboarding.correctionRequest(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/onboarding/corrections/:correctionId/review')
  @HttpCode(HttpStatus.OK)
  reviewCorrection(
    @Req() request: ContextRequest, @Param('id', uuidParam) id: string,
    @Param('correctionId', new ZodPipe(z.string().uuid())) correctionId: string,
    @Body(new ZodPipe(correctionReviewSchema)) input: CorrectionReviewInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.onboarding.reviewCorrection(requireContext(request), id, correctionId, input, requireIdempotencyKey(key));
  }
}
