import type { Response } from 'express';
import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { z } from 'zod';
import { requireContext, type ContextRequest } from '../common/request-context';
import { ZodPipe } from '../common/zod.pipe';
import type { Principal } from '../identity/principal';
import { Public } from '../identity/public.decorator';
import { CrmService } from './crm.service';
import {
  crmAutomationRuleCreateSchema, crmAutomationRuleUpdateSchema,
  crmCampaignCreateSchema, crmCampaignUpdateSchema, crmCampaignScheduleSchema,
  crmSegmentCreateSchema, crmSegmentUpdateSchema, crmSuppressSchema, crmRecoverSchema,
  crmTemplateCreateSchema, crmTemplateUpdateSchema, crmAnalyticsQuerySchema, crmSegmentListQuerySchema,
} from '@jp2/contracts';

const uuidPipe = new ZodPipe(z.string().uuid());

@Controller('crm')
export class CrmController {
  constructor(private readonly crm: CrmService) {}

  private principal(request: ContextRequest): Principal {
    return requireContext(request).principal;
  }

  /* ---- Meus dados ---- */

  @Get('me')
  async me(@Req() request: ContextRequest) {
    return this.crm.profileOwn(this.principal(request));
  }

  @Get('buyers')
  async listBuyers(@Req() request: ContextRequest, @Query(new ZodPipe(crmSegmentListQuerySchema)) query: { cursor?: string; limit: number }) {
    return this.crm.listBuyers(this.principal(request), query);
  }

  @Get('buyers/:id')
  async profile(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.profile(this.principal(request), id);
  }

  @Get('exports/buyers.csv')
  async exportCsv(@Req() request: ContextRequest, @Query('organizerId', new ZodPipe(z.string().uuid().optional())) organizerId: string | undefined, @Res() response: Response) {
    const csv = await this.crm.exportBuyersCsv(this.principal(request), organizerId ? { organizerId } : {});
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', 'attachment; filename="crm-buyers-export.csv"');
    response.send(csv);
  }

  /* ---- Segments ---- */

  @Get('segments')
  async listSegments(@Req() request: ContextRequest) {
    return this.crm.listSegments(this.principal(request));
  }

  @Post('segments')
  async createSegment(@Req() request: ContextRequest, @Body(new ZodPipe(crmSegmentCreateSchema)) input: unknown) {
    return this.crm.createSegment(this.principal(request), input);
  }

  @Get('segments/:id')
  async getSegment(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.getSegment(this.principal(request), id);
  }

  @Patch('segments/:id')
  async updateSegment(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string, @Body(new ZodPipe(crmSegmentUpdateSchema)) input: unknown) {
    return this.crm.updateSegment(this.principal(request), id, input);
  }

  @Post('segments/:id/recompute')
  async recomputeSegment(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.recomputeSegment(this.principal(request), id);
  }

  @Delete('segments/:id')
  async deleteSegment(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.deleteSegment(this.principal(request), id);
  }

  /* ---- Campaigns ---- */

  @Get('campaigns')
  async listCampaigns(@Req() request: ContextRequest) {
    return this.crm.listCampaigns(this.principal(request));
  }

  @Post('campaigns')
  async createCampaign(@Req() request: ContextRequest, @Body(new ZodPipe(crmCampaignCreateSchema)) input: unknown) {
    return this.crm.createCampaign(this.principal(request), input);
  }

  @Get('campaigns/:id')
  async getCampaign(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.getCampaign(this.principal(request), id);
  }

  @Patch('campaigns/:id')
  async updateCampaign(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string, @Body(new ZodPipe(crmCampaignUpdateSchema)) input: unknown) {
    return this.crm.updateCampaign(this.principal(request), id, input);
  }

  @Delete('campaigns/:id')
  async deleteCampaign(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.deleteCampaign(this.principal(request), id);
  }

  @Post('campaigns/:id/schedule')
  async scheduleCampaign(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string, @Body(new ZodPipe(crmCampaignScheduleSchema)) input: unknown) {
    return this.crm.scheduleCampaign(this.principal(request), id, input);
  }

  @Get('campaigns/:id/preview')
  async previewCampaign(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.previewCampaign(this.principal(request), id);
  }

  @Post('campaigns/:id/send')
  async sendCampaign(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.sendCampaign(this.principal(request), id);
  }

  @Get('campaigns/:id/results')
  async campaignResults(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.campaignResults(this.principal(request), id);
  }

  /* ---- Templates ---- */

  @Get('templates')
  async listTemplates(@Req() request: ContextRequest) {
    return this.crm.listTemplates(this.principal(request));
  }

  @Post('templates')
  async createTemplate(@Req() request: ContextRequest, @Body(new ZodPipe(crmTemplateCreateSchema)) input: unknown) {
    return this.crm.createTemplate(this.principal(request), input);
  }

  @Patch('templates/:id')
  async updateTemplate(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string, @Body(new ZodPipe(crmTemplateUpdateSchema)) input: unknown) {
    return this.crm.updateTemplate(this.principal(request), id, input);
  }

  @Delete('templates/:id')
  async deleteTemplate(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.deleteTemplate(this.principal(request), id);
  }

  /* ---- Suppressions ---- */

  @Get('suppressions')
  async listSuppressions(@Req() request: ContextRequest) {
    return this.crm.listSuppressions(this.principal(request));
  }

  @Post('suppressions')
  async createSuppression(@Req() request: ContextRequest, @Body(new ZodPipe(crmSuppressSchema)) input: unknown) {
    return this.crm.addSuppression(this.principal(request), input);
  }

  @Delete('suppressions/:id')
  async deleteSuppression(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.deleteSuppression(this.principal(request), id);
  }

  /* ---- Automations ---- */

  @Get('automations')
  async listAutomations(@Req() request: ContextRequest) {
    return this.crm.listAutomations(this.principal(request));
  }

  @Post('automations')
  async createAutomation(@Req() request: ContextRequest, @Body(new ZodPipe(crmAutomationRuleCreateSchema)) input: unknown) {
    return this.crm.createAutomation(this.principal(request), input);
  }

  // Specific literal routes (runs, runs/process) must be declared BEFORE the
  // parameterised :id routes — NestJS matches in declaration order and
  // `runs` is not a UUID, so the :id route swallows it otherwise.
  @Get('automations/runs')
  async listAutomationsRuns(@Req() request: ContextRequest) {
    return this.crm.listAutomationRuns(this.principal(request));
  }

  @Post('automations/runs/process')
  async processAutomationQueue(@Req() request: ContextRequest) {
    return this.crm.processAutomationQueue(this.principal(request));
  }

  @Get('automations/:id')
  async getAutomation(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.getAutomation(this.principal(request), id);
  }

  @Patch('automations/:id')
  async updateAutomation(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string, @Body(new ZodPipe(crmAutomationRuleUpdateSchema)) input: unknown) {
    return this.crm.updateAutomation(this.principal(request), id, input);
  }

  @Delete('automations/:id')
  async deleteAutomation(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.deleteAutomation(this.principal(request), id);
  }

  @Post('automations/:id/run')
  async runAutomation(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string) {
    return this.crm.runAutomationNow(this.principal(request), id);
  }

  /* ---- Recovery ---- */

  @Get('recovery/abandonments')
  async listAbandonments(@Req() request: ContextRequest, @Query(new ZodPipe(z.object({ organizerId: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }).strict())) query: { organizerId?: string; limit: number }) {
    return this.crm.listAbandonments(this.principal(request), query);
  }

  @Post('recovery/sweep')
  async sweepAbandonments(@Req() request: ContextRequest) {
    return this.crm.sweepAbandonments(this.principal(request));
  }

  @Post('recovery/abandonments/:id/recover')
  async recoverAbandonment(@Req() request: ContextRequest, @Param('id', uuidPipe) id: string, @Body(new ZodPipe(crmRecoverSchema)) input: unknown) {
    return this.crm.markRecovered(this.principal(request), id, input);
  }

  @Get('recovery/eligibility')
  async recoveryEligibility(@Req() request: ContextRequest, @Query(new ZodPipe(z.object({ organizerId: z.string().uuid().optional(), windowHours: z.coerce.number().int().min(1).max(720).default(72) }).strict())) query: { organizerId?: string; windowHours: number }) {
    return this.crm.recoveryEligibility(this.principal(request), query);
  }

  @Get('recovery/metrics')
  async recoveryMetrics(@Req() request: ContextRequest, @Query(new ZodPipe(z.object({ organizerId: z.string().uuid().optional() }).strict())) query: { organizerId?: string }) {
    return this.crm.recoveryMetrics(this.principal(request), query);
  }

  /* ---- Analytics ---- */

  @Get('analytics/overview')
  async overview(@Req() request: ContextRequest, @Query(new ZodPipe(crmAnalyticsQuerySchema)) query: { windowDays: number; organizerId?: string }) {
    return this.crm.overview(this.principal(request), query);
  }

  @Get('analytics/events')
  async eventsEvolution(@Req() request: ContextRequest) {
    return this.crm.eventsEvolution(this.principal(request));
  }

  @Get('analytics/categories')
  async categoriesEvolution(@Req() request: ContextRequest) {
    return this.crm.categoriesEvolution(this.principal(request));
  }

  @Get('analytics/origin')
  async originAnalytics(@Req() request: ContextRequest, @Query(new ZodPipe(crmAnalyticsQuerySchema)) query: { windowDays: number; organizerId?: string }) {
    return this.crm.originAnalytics(this.principal(request), { windowDays: query.windowDays });
  }

  @Get('analytics/campaigns')
  async topCampaigns(@Req() request: ContextRequest, @Query(new ZodPipe(crmAnalyticsQuerySchema)) query: { windowDays: number; organizerId?: string }) {
    return this.crm.topCampaigns(this.principal(request), { windowDays: query.windowDays });
  }

  @Get('analytics/reports-by-organizer')
  async reportsByOrganizer(@Req() request: ContextRequest) {
    return this.crm.reportsByOrganizer(this.principal(request));
  }

  /* ---- Providers ---- */

  @Get('providers')
  async listProviders(@Req() request: ContextRequest) {
    return this.crm.listProviders(this.principal(request));
  }

  @Get('providers/check')
  async checkProviders(@Req() request: ContextRequest) {
    return this.crm.checkProviderConnectivity(this.principal(request));
  }

  /* ---- Email provider webhooks (unsigned public; verified by HMAC) ---- */

  @Public()
  @Post('providers/webhooks/email')
  @HttpCode(HttpStatus.OK)
  async processEmailWebhook(@Req() request: ContextRequest, @Headers() headers: Record<string, string | string[] | undefined>) {
    return this.crm.processEmailWebhook(request.rawBody, headers);
  }
}
