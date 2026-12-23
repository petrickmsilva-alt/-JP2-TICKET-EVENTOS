import { randomUUID } from 'node:crypto';
import { CRM_SEGMENT_KINDS, CRM_AUTOMATION_TRIGGERS, CRM_AUTOMATION_ACTIONS, CRM_CAMPAIGN_KINDS, CRM_TEMPLATE_KINDS } from '@jp2/contracts';

/** Stat snapshot of an identified buyer (never an anonymous visitor). */
export interface BuyerStats {
  userId: string;
  fullName: string | null;
  email: string | null;
  paidOrders: number;
  spentCents: number;
  lastPaidAt: Date | null;
  categoryCodes: string[];
  favoriteCategoryCodes: string[];
  cities: string[];
  pastEventStarts: Date[];
  campaignCodes: string[];
  hasFavorite: boolean;
}

export interface SegmentFiltersLike {
  categoryCode?: string;
  city?: string;
  bandMinCents?: number;
  bandMaxCents?: number;
  campaignCode?: string;
  days?: number;
}

export function filterSegmentMembers(statsList: BuyerStats[], kind: string, filters: SegmentFiltersLike, now: Date): BuyerStats[] {
  const days = filters.days ?? 0;
  const nowMs = now.getTime();
  return statsList.filter((stats) => {
    switch (kind) {
      case 'frequent_buyer': return stats.paidOrders >= 2;
      case 'occasional_buyer': return stats.paidOrders === 1;
      case 'favored': return stats.hasFavorite;
      case 'interest_category': {
        if (!filters.categoryCode) return false;
        const code = filters.categoryCode.toUpperCase();
        return stats.categoryCodes.includes(code) || stats.favoriteCategoryCodes.includes(code);
      }
      case 'city_buyer': {
        if (!filters.city) return false;
        const needle = filters.city.trim().toLowerCase();
        return stats.cities.some((city) => city.toLowerCase().includes(needle));
      }
      case 'value_band': {
        const min = filters.bandMinCents ?? 0;
        const max = filters.bandMaxCents ?? Number.MAX_SAFE_INTEGER;
        return stats.spentCents >= min && stats.spentCents <= max;
      }
      case 'previous_event': {
        if (!days) return false;
        const threshold = new Date(nowMs - days * 24 * 60 * 60 * 1000);
        return stats.pastEventStarts.some((startsAt) => startsAt <= threshold);
      }
      case 'campaign_audience': {
        if (!filters.campaignCode) return false;
        const code = filters.campaignCode.toUpperCase();
        return stats.campaignCodes.includes(code);
      }
      case 'inactive': {
        if (!days) return false;
        if (!stats.lastPaidAt) return true;
        const threshold = new Date(nowMs - days * 24 * 60 * 60 * 1000);
        return stats.lastPaidAt <= threshold;
      }
      default: return false;
    }
  });
}

export function isCrmSegmentTriggerValid(trigger: string): boolean {
  return (CRM_AUTOMATION_TRIGGERS as readonly string[]).includes(trigger);
}

export function isCrmAutomationAction(action: string): boolean {
  return (CRM_AUTOMATION_ACTIONS as readonly string[]).includes(action);
}

export function isCrmCampaignKind(kind: string): boolean {
  return (CRM_CAMPAIGN_KINDS as readonly string[]).includes(kind);
}

export function isCrmTemplateKind(kind: string): boolean {
  return (CRM_TEMPLATE_KINDS as readonly string[]).includes(kind);
}

export function isCrmSegmentKind(kind: string): boolean {
  return (CRM_SEGMENT_KINDS as readonly string[]).includes(kind);
}

export function moneyToCents(amount: bigint | number | string): number {
  if (typeof amount === 'bigint') return Number(amount);
  if (typeof amount === 'number') return Math.trunc(amount);
  const n = Number(amount);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

export function iso(value: Date | null | undefined): string | null {
  if (!value) return null;
  try { return value.toISOString(); } catch { return null; }
}

export function csvEscape(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(text)) text = `"${text.replaceAll('"', '""')}"`;
  return text;
}

export function correlationId(): string {
  return randomUUID();
}
