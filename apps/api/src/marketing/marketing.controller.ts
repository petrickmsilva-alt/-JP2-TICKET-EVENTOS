import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { featuredFlagSchema, marketingVisitCreateSchema, type FeaturedFlagInput, type MarketingVisitCreateInput } from '@jp2/contracts';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { Public } from '../identity/public.decorator';
import { MarketingService } from './marketing.service';

const uuidPipe = new ZodPipe(z.string().uuid());

@Controller('public/marketing')
export class PublicMarketingController {
  constructor(private readonly marketing: MarketingService) {}

  /** Public campaign visit beacon. Body validation and rate limiting keep this cheap. */
  @Public()
  @Post('visits')
  @HttpCode(HttpStatus.ACCEPTED)
  record(@Req() request: ContextRequest, @Body(new ZodPipe(marketingVisitCreateSchema)) input: MarketingVisitCreateInput) {
    return this.marketing.recordVisit(input, this.ip(request));
  }

  private ip(request: ContextRequest): string {
    return request.ip ?? 'unknown';
  }
}

@Controller('marketing')
export class MarketingController {
  constructor(private readonly marketing: MarketingService) {}

  @Get('campaigns')
  campaigns(@Req() request: ContextRequest) {
    return this.marketing.campaigns(requireContext(request).principal);
  }

  @Get('events/:id/stats')
  eventStats(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.marketing.eventStats(requireContext(request).principal, id);
  }

  /* ---------- Vitrine / destaques (somente interno) ---------- */

  @Get('featured')
  featured(@Req() request: ContextRequest) {
    return this.marketing.listFeatured(requireContext(request));
  }

  @Post('featured/:eventId')
  @HttpCode(HttpStatus.OK)
  setFeatured(
    @Req() request: ContextRequest, @Param('eventId', uuidPipe) eventId: string,
    @Body(new ZodPipe(featuredFlagSchema)) input: FeaturedFlagInput,
  ) {
    return this.marketing.setFeatured(requireContext(request), eventId, input);
  }
}
