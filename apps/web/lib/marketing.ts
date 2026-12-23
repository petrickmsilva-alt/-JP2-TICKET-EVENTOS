import { apiFetch } from './api';

export interface MarketingCampaignSummary {
  campaignCode: string;
  visits: number;
  ordersPaid: number;
  revenueCents: number;
}

export interface EventMarketingStats {
  eventId: string;
  views: number;
  ordersPaid: number;
  ordersPending: number;
  revenueCents: number;
  ticketsIssued: number;
  couponsUsed: number;
  campaigns: MarketingCampaignSummary[];
}

export function listCampaigns(): Promise<{ campaigns: MarketingCampaignSummary[] }> {
  return apiFetch<{ campaigns: MarketingCampaignSummary[] }>('/marketing/campaigns');
}

export function eventMarketingStats(eventId: string): Promise<EventMarketingStats> {
  return apiFetch<EventMarketingStats>(`/marketing/events/${encodeURIComponent(eventId)}/stats`);
}
