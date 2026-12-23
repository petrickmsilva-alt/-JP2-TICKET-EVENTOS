import { z } from 'zod';
import { MARKETPLACE_KINDS } from './marketplace';

/** Sanitized campaign code carried by an event URL (?utm_campaign=...). */
export const marketingCampaignCodeSchema = z.string().trim().toUpperCase()
  .regex(/^[A-Z0-9]([A-Z0-9-]{0,62}[A-Z0-9])?$/u, 'Campaign code must be 1-64 chars: A-Z, 0-9 and hyphens')
  .max(64);

const utmField = z.string().trim().max(120).regex(/^[\p{L}\p{N} _./-]+$/u, 'Only letters, numbers and basic punctuation').optional();

/** Body for a public campaign visit beacon. No PII, no IPs, no raw URLs. */
export const marketingVisitCreateSchema = z.object({
  slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).max(120).optional(),
  kind: z.enum(MARKETPLACE_KINDS).default('visit'),
  path: z.string().trim().max(200).optional(),
  referrerHost: z.string().trim().max(200).optional(),
  utmSource: utmField,
  utmMedium: utmField,
  utmCampaign: utmField,
  utmTerm: utmField,
  utmContent: utmField,
}).strict().refine((value) => {
  if (value.kind === 'visit') return Boolean(value.utmCampaign || value.utmSource || value.utmMedium || value.utmTerm || value.utmContent);
  return true;
}, {
  message: 'At least one UTM parameter is required', path: ['utmCampaign'],
});

export type MarketingVisitCreateInput = z.infer<typeof marketingVisitCreateSchema>;

export type MarketingCampaignSummary = {
  campaignCode: string;
  visits: number;
  ordersPaid: number;
  revenueCents: number;
};

export type EventMarketingStats = {
  eventId: string;
  views: number;
  ordersPaid: number;
  ordersPending: number;
  revenueCents: number;
  ticketsIssued: number;
  couponsUsed: number;
  campaigns: MarketingCampaignSummary[];
};
