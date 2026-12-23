import { z } from 'zod';
import { marketingCampaignCodeSchema } from './marketing';

/**
 * Fluxo J — CRM, automação comercial e inteligência de vendas.
 *
 * O CRM nunca transforma visitantes anônimos ou não identificados em perfis
 * identificados: segmentos, campanhas e recuperação operam somente sobre
 * usuários identificados (compradores) com base consentida. Marcadores de
 * visita/campanha (HTTP beacon) seguem sem PII e sem identidade.
 */

export const CRM_SEGMENT_KINDS = [
  'frequent_buyer',
  'occasional_buyer',
  'interest_category',
  'favored',
  'city_buyer',
  'value_band',
  'previous_event',
  'campaign_audience',
  'inactive',
] as const;
export type CrmSegmentKind = typeof CRM_SEGMENT_KINDS[number];

export const CRM_AUTOMATION_TRIGGERS = [
  'new_event_published',
  'new_batch_available',
  'price_change',
  'event_near',
  'order_created',
  'order_cancelled',
  'refund',
  'favorite',
  'campaign_started',
  'segment_updated',
] as const;
export type CrmAutomationTrigger = typeof CRM_AUTOMATION_TRIGGERS[number];

export const CRM_AUTOMATION_ACTIONS = [
  'create_campaign',
  'send_email',
  'schedule_communication',
  'update_segment',
  'record_interaction',
  'generate_report',
] as const;
export type CrmAutomationAction = typeof CRM_AUTOMATION_ACTIONS[number];

export const CRM_CAMPAIGN_KINDS = ['EVENT', 'ORGANIZER', 'SEGMENT', 'INSTITUTION'] as const;
export type CrmCampaignKind = typeof CRM_CAMPAIGN_KINDS[number];

export const CRM_CAMPAIGN_STATUSES = ['DRAFT', 'SCHEDULED', 'SENDING', 'SENT', 'PAUSED', 'FAILED'] as const;
export type CrmCampaignStatus = typeof CRM_CAMPAIGN_STATUSES[number];

export const CRM_TEMPLATE_KINDS = ['transactional', 'marketing'] as const;
export type CrmTemplateKind = typeof CRM_TEMPLATE_KINDS[number];

export const CRM_SUPPRESSION_REASONS = ['unsubscribed', 'bounced', 'hard_bounce', 'consent_revoked', 'manual'] as const;
export type CrmSuppressionReason = typeof CRM_SUPPRESSION_REASONS[number];

export const CRM_INTERACTION_KINDS = [
  'email_sent',
  'email_opened',
  'email_clicked',
  'checkout_abandoned',
  'checkout_recovered',
  'campaign_sent',
  'report_generated',
  'automation_run',
] as const;
export type CrmInteractionKind = typeof CRM_INTERACTION_KINDS[number];

export const CRM_SENDER_PROVIDERS = ['unconfigured'] as const;
export type CrmSenderProvider = typeof CRM_SENDER_PROVIDERS[number];

const isoDate = z.string().datetime({ offset: true });

/* ---------------- Segmentos ---------------- */

/** Filtros operacionais suportados pelos segmentos dinâmicos. */
export const crmSegmentFiltersSchema = z.object({
  categoryCode: z.string().trim().min(2).max(80).optional(),
  city: z.string().trim().min(2).max(120).optional(),
  bandMinCents: z.coerce.number().int().min(0).optional(),
  bandMaxCents: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  campaignCode: z.string().trim().toUpperCase().max(64).optional(),
  days: z.coerce.number().int().min(1).max(3650).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.bandMinCents !== undefined && value.bandMaxCents !== undefined
    && value.bandMaxCents < value.bandMinCents) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'bandMaxCents must be >= bandMinCents', path: ['bandMaxCents'] });
  }
});
export type CrmSegmentFilters = z.infer<typeof crmSegmentFiltersSchema>;

const kindRequires = (kind: string): ReadonlyArray<string> => {
  switch (kind) {
    case 'interest_category': return ['categoryCode'];
    case 'city_buyer': return ['city'];
    case 'value_band': return ['bandMinCents', 'bandMaxCents'];
    case 'previous_event': return ['days'];
    case 'campaign_audience': return ['campaignCode'];
    case 'inactive': return ['days'];
    default: return [];
  }
};

export const crmSegmentCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  kind: z.enum(CRM_SEGMENT_KINDS),
  filters: crmSegmentFiltersSchema.default({}),
  organizerId: z.string().uuid().optional(),
}).strict().superRefine((value, ctx) => {
  for (const key of kindRequires(value.kind)) {
    if ((value.filters as Record<string, unknown>)[key] === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `filters.${key} is required for ${value.kind}`, path: ['filters', key] });
    }
  }
  if (value.kind === 'campaign_audience' && value.filters.campaignCode
    && !marketingCampaignCodeSchema.safeParse(value.filters.campaignCode).success) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid campaign code', path: ['filters', 'campaignCode'] });
  }
});
export type CrmSegmentCreateInput = z.infer<typeof crmSegmentCreateSchema>;

export const crmSegmentUpdateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  kind: z.enum(CRM_SEGMENT_KINDS).optional(),
  filters: crmSegmentFiltersSchema.optional(),
  status: z.enum(['ACTIVE', 'PAUSED']).optional(),
  organizerId: z.string().uuid().optional(),
}).strict();
export type CrmSegmentUpdateInput = z.infer<typeof crmSegmentUpdateSchema>;

export const crmSegmentListQuerySchema = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
}).strict();
export type CrmSegmentListQuery = z.infer<typeof crmSegmentListQuerySchema>;

/* ---------------- Automação ---------------- */

export const crmAutomationRuleCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  trigger: z.enum(CRM_AUTOMATION_TRIGGERS),
  action: z.enum(CRM_AUTOMATION_ACTIONS),
  config: z.record(z.string(), z.unknown()).default({}),
  enabled: z.boolean().default(true),
  version: z.number().int().positive().optional(),
}).strict().superRefine((value, ctx) => {
  const configKeys = Object.keys(value.config);
  const allowed = ['segmentId', 'templateId', 'campaignName', 'campaignKind', 'daysBefore', 'leadHours'];
  for (const key of configKeys) {
    if (!allowed.includes(key)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Unknown automation config key: ${key}`, path: ['config', key] });
    }
  }
  if (value.action === 'create_campaign' || value.action === 'schedule_communication') {
    if (!(typeof value.config.campaignName === 'string' && value.config.campaignName.trim().length >= 2)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'config.campaignName is required for this action', path: ['config', 'campaignName'] });
    }
  }
  if ((value.action === 'send_email' || value.action === 'schedule_communication') && value.config.templateId !== undefined
    && !z.string().uuid().safeParse(value.config.templateId).success) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'config.templateId must be a UUID', path: ['config', 'templateId'] });
  }
  if (value.action === 'update_segment' && value.config.segmentId !== undefined
    && !z.string().uuid().safeParse(value.config.segmentId).success) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'config.segmentId must be a UUID', path: ['config', 'segmentId'] });
  }
  if (value.trigger === 'event_near') {
    const daysBefore = value.config.daysBefore;
    if (daysBefore !== undefined
      && (typeof daysBefore !== 'number' || !Number.isInteger(daysBefore) || daysBefore < 1 || daysBefore > 365)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'config.daysBefore must be an integer between 1 and 365', path: ['config', 'daysBefore'] });
    }
  }
});
export type CrmAutomationRuleCreateInput = z.infer<typeof crmAutomationRuleCreateSchema>;

export const crmAutomationRuleUpdateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  trigger: z.enum(CRM_AUTOMATION_TRIGGERS).optional(),
  action: z.enum(CRM_AUTOMATION_ACTIONS).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  enabled: z.boolean().optional(),
  version: z.number().int().positive().optional(),
}).strict();
export type CrmAutomationRuleUpdateInput = z.infer<typeof crmAutomationRuleUpdateSchema>;

/* ---------------- Campanhas ---------------- */

export const crmCampaignCreateSchema = z.object({
  name: z.string().trim().min(2).max(160),
  kind: z.enum(CRM_CAMPAIGN_KINDS),
  organizerId: z.string().uuid().optional(),
  eventId: z.string().uuid().optional(),
  segmentId: z.string().uuid().optional(),
  templateId: z.string().uuid().optional(),
  scheduledAt: isoDate.optional(),
  version: z.number().int().positive().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.kind === 'EVENT' && !value.eventId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'eventId is required for EVENT campaigns', path: ['eventId'] });
  }
  if (value.kind === 'SEGMENT' && !value.segmentId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'segmentId is required for SEGMENT campaigns', path: ['segmentId'] });
  }
  if (value.kind === 'INSTITUTION' && value.organizerId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'INSTITUTION campaigns must not target an organizer', path: ['organizerId'] });
  }
});
export type CrmCampaignCreateInput = z.infer<typeof crmCampaignCreateSchema>;

export const crmCampaignUpdateSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  organizerId: z.string().uuid().nullable().optional(),
  eventId: z.string().uuid().nullable().optional(),
  segmentId: z.string().uuid().nullable().optional(),
  templateId: z.string().uuid().nullable().optional(),
  scheduledAt: isoDate.nullable().optional(),
  version: z.number().int().positive().optional(),
}).strict();
export type CrmCampaignUpdateInput = z.infer<typeof crmCampaignUpdateSchema>;

export const crmCampaignScheduleSchema = z.object({
  scheduledAt: isoDate.nullable(),
  version: z.number().int().positive().optional(),
}).strict();
export type CrmCampaignScheduleInput = z.infer<typeof crmCampaignScheduleSchema>;

/* ---------------- Templates ---------------- */

export const crmTemplateCreateSchema = z.object({
  name: z.string().trim().min(2).max(160),
  kind: z.enum(CRM_TEMPLATE_KINDS),
  subject: z.string().trim().min(2).max(200),
  bodyHtml: z.string().trim().max(40_000).default(''),
  organizerId: z.string().uuid().optional(),
  version: z.number().int().positive().optional(),
}).strict();
export type CrmTemplateCreateInput = z.infer<typeof crmTemplateCreateSchema>;

export const crmTemplateUpdateSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  kind: z.enum(CRM_TEMPLATE_KINDS).optional(),
  subject: z.string().trim().min(2).max(200).optional(),
  bodyHtml: z.string().trim().max(40_000).optional(),
  active: z.boolean().optional(),
  version: z.number().int().positive().optional(),
}).strict();
export type CrmTemplateUpdateInput = z.infer<typeof crmTemplateUpdateSchema>;

/* ---------------- Supressão ---------------- */

export const crmSuppressSchema = z.object({
  contactType: z.enum(['USER', 'EMAIL']),
  userId: z.string().uuid().optional(),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()).optional(),
  reason: z.enum(CRM_SUPPRESSION_REASONS),
  source: z.enum(['newsletter', 'campaign', 'bounce', 'manual']).default('manual'),
}).strict().superRefine((value, ctx) => {
  if (value.contactType === 'USER' && !value.userId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'userId is required for USER suppressions', path: ['userId'] });
  }
  if (value.contactType === 'EMAIL' && !value.email) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'email is required for EMAIL suppressions', path: ['email'] });
  }
});
export type CrmSuppressInput = z.infer<typeof crmSuppressSchema>;

/* ---------------- Recuperação de vendas ---------------- */

export const crmRecoverSchema = z.object({
  orderId: z.string().uuid(),
  recoveredOrderId: z.string().uuid(),
}).strict();
export type CrmRecoverInput = z.infer<typeof crmRecoverSchema>;

/* ---------------- Seller config ---------------- */

export const crmProviderConfigSchema = z.object({
  providerCode: z.literal('unconfigured'),
  enabled: z.boolean().default(false),
}).strict();
export type CrmProviderConfigInput = z.infer<typeof crmProviderConfigSchema>;

/* ---------------- Interação ---------------- */

export const crmInteractionKindSchema = z.enum(CRM_INTERACTION_KINDS);

/* ---------------- Analytics ---------------- */

export const crmAnalyticsQuerySchema = z.object({
  windowDays: z.coerce.number().int().min(1).max(365).default(30),
  organizerId: z.string().uuid().optional(),
}).strict();
export type CrmAnalyticsQuery = z.infer<typeof crmAnalyticsQuerySchema>;

/* ---------------- Email provider webhooks ---------------- */

/**
 * Eventos de webhook do provedor de e-mail. Apenas mensagens recebidas de um
 * provedor configurado e-verificado podem ser aceites.
 */
export const crmEmailWebhookEventSchema = z.object({
  event: z.enum(['delivered', 'opened', 'clicked', 'failed', 'hard_bounce', 'rejected']),
  providerMessageId: z.string().trim().min(1).max(200).optional(),
  email: z.string().trim().email().max(320).optional(),
  campaignId: z.string().uuid().optional(),
  userId: z.string().uuid().optional(),
  reason: z.string().trim().max(200).optional(),
}).strict().superRefine((value, ctx) => {
  if (!value.providerMessageId && !value.campaignId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'providerMessageId or campaignId is required', path: ['providerMessageId'] });
  }
  if (value.campaignId && !value.email && !value.userId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'email or userId is required when campaignId is provided', path: ['email'] });
  }
});
export type CrmEmailWebhookEvent = z.infer<typeof crmEmailWebhookEventSchema>;
