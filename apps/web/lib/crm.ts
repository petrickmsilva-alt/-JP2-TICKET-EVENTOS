import { apiFetch } from './api';

/* Tipos espelhando as respostas da API CRM (Fluxo J). */

export interface BuyerSummary {
  userId: string;
  fullName: string | null;
  email: string | null;
  status: string | null;
  paidOrders: number;
  pendingOrders: number;
  spentCents: number;
  lastOrderAt: string | null;
  organizerIds: string[];
  campaigns: string[];
}

export interface BuyerProfile {
  basis: string;
  id: string;
  fullName: string | null;
  email: string | null;
  status: string | null;
  isRegisteredBuyer: boolean;
  createdAt: string | null;
  orders: {
    total: number;
    paid: number;
    totalSpentCents: number;
    lastOrderAt: string | null;
    repurchase: boolean;
    recent: Array<{ id: string; orderNumber: string | null; status: string; totalAmountCents: number; currencyCode: string; paidAt: string | null; campaignCode: string | null; eventId: string; eventTitle: string | null }>;
  };
  tickets: {
    issued: number;
    used: number;
    cancelled: number;
    events: Array<{ title: string; startsAt: string | null }>;
  };
  favorites: Array<{ eventId: string; title: string | null; slug: string | null; startsAt: string | null; createdAt: string | null }>;
  consultedEvents: Array<{ eventId: string; title: string; slug: string; startsAt: string; category: { code: string; name: string } | null }>;
  originCampaigns: Array<{ campaignCode: string; orders: number; revenueCents: number }>;
  categoryPreferences: Array<{ code: string; name: string; score: number }>;
  communication: Array<{ id: string; campaignId: string; status: string; sentAt: string | null }>;
  consents: {
    newsletter: { consent: boolean; version: number | null; updatedAt: string | null; email: string | null } | null;
    suppression: { reason: string; source: string; createdAt: string | null } | null;
  };
  unsubscribed: boolean;
}

export interface Segment {
  id: string;
  name: string;
  kind: string;
  filters: Record<string, unknown>;
  status: string;
  memberCount: number;
  organizerId: string | null;
  version: number;
  createdAt: string | null;
  updatedAt: string | null;
  ownerUserId?: string | null;
}

export interface SegmentMember {
  userId: string;
  fullName: string | null;
  email: string | null;
  paidOrders: number;
  spentCents: number;
  lastPaidAt: string | null;
}

export interface Campaign {
  id: string;
  name: string;
  kind: string;
  status: string;
  organizerId: string | null;
  eventId: string | null;
  segmentId: string | null;
  templateId: string | null;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  version: number;
  createdAt: string | null;
  updatedAt: string | null;
  createdBy?: string | null;
  byStatus?: Record<string, number>;
  deliveryCount?: number;
}

export interface CampaignPreview {
  campaignId: string;
  name: string;
  kind: string;
  template: { subject: string; bodyHtml: string } | null;
  recipientsTotal: number;
  recipientsEligible: number;
  suppressed: number;
  noConsent: number;
  scheduledAt: string | null;
  basis: string;
}

export interface CampaignResults {
  campaignId: string;
  status: string;
  deliveries: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  failed: number;
  suppressed: number;
  byStatus: Record<string, number>;
  basis: string;
}

export interface CampaignSendResult {
  campaignId: string;
  status: string;
  sent: number;
  failed: number;
  suppressed: number;
  recipients: number;
  provider: string;
  providerReady: boolean;
}

export interface Template {
  id: string;
  name: string;
  kind: string;
  subject: string;
  active: boolean;
  organizerId: string | null;
  version: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface Suppression {
  id: string;
  contactType: string;
  userId: string | null;
  email: string | null;
  reason: string;
  source: string;
  createdAt: string | null;
}

export interface AutomationRule {
  id: string;
  name: string;
  trigger: string;
  action: string;
  config: Record<string, unknown>;
  enabled: boolean;
  organizerId: string | null;
  version: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AutomationRun {
  id: string;
  ruleId: string;
  trigger: string;
  action: string;
  status: string;
  attemptCount: number;
  errorCode: string | null;
  nextRetryAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface Abandonment {
  id: string;
  eventId: string;
  organizerId: string;
  orderId: string;
  buyerUserId: string;
  campaignCode: string | null;
  abandonedAt: string;
  expiresAt: string;
  recoveredAt: string | null;
  recoveredOrderId: string | null;
}

export interface RecoveryEligibility {
  windowHours: number;
  items: Array<{
    abandonmentId: string;
    buyerUserId: string;
    email: string;
    fullName: string;
    eventId: string;
    campaignCode: string | null;
    abandonedAt: string;
    expiresAt: string;
  }>;
}

export interface RecoveryMetrics {
  basis: string;
  abandoned: number;
  recovered: number;
  recoveryRate: number;
  recoveredRevenueCents: number;
  windowDays: number;
}

export interface Overview {
  scope: string;
  windowDays: number;
  basis: string;
  visitors: number;
  visitsByKind: Record<string, number>;
  leadsConsented: number;
  buyers: number;
  repeatBuyers: number;
  conversionRate: number;
  revenueCents: number;
  attributedRevenueCents: number;
  attributedOrders: number;
  recoveredRevenueCents: number;
  recoveredCount: number;
  totalFavorites: number;
}

export interface ProviderStatus {
  providerCode: string;
  configured: boolean;
  ready: boolean;
  credentialsPresent: { apiKey: boolean; webhookSecret: boolean; apiBaseUrl: boolean; fromEmail: boolean };
  supported: boolean;
  note: string;
}

export interface ProviderConnectivity {
  providerCode: string;
  ready: boolean;
  checkedAt: string;
  errorCode: string;
  note: string;
}

export const crmApi = {
  // Perfil próprio / compradores
  me: () => apiFetch<BuyerProfile>('/crm/me'),
  listBuyers: (limit = 60, cursor?: string) => apiFetch<{ items: BuyerSummary[]; total: number; nextCursor: string | null }>(`/crm/buyers?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`),
  buyerProfile: (id: string) => apiFetch<BuyerProfile>(`/crm/buyers/${id}`),
  exportBuyersCsvUrl: (organizerId?: string) => `/api/v1/crm/exports/buyers.csv${organizerId ? `?organizerId=${organizerId}` : ''}`,
  // Segmentos
  listSegments: () => apiFetch<{ items: Segment[]; total: number }>('/crm/segments'),
  createSegment: (input: { name: string; kind: string; filters: Record<string, unknown>; organizerId?: string }) =>
    apiFetch<Segment>('/crm/segments', { method: 'POST', body: input }),
  getSegment: (id: string) => apiFetch<Segment & { members: SegmentMember[] }>(`/crm/segments/${id}`),
  patchSegment: (id: string, input: { name?: string; kind?: string; filters?: Record<string, unknown>; status?: string }) =>
    apiFetch<Segment>(`/crm/segments/${id}`, { method: 'PATCH', body: input }),
  recomputeSegment: (id: string) => apiFetch<Segment>(`/crm/segments/${id}/recompute`, { method: 'POST', body: {} }),
  deleteSegment: (id: string) => apiFetch<{ deleted: boolean }>(`/crm/segments/${id}`, { method: 'DELETE' }),
  // Campanhas
  listCampaigns: () => apiFetch<{ items: Campaign[]; total: number }>('/crm/campaigns'),
  createCampaign: (input: { name: string; kind: string; eventId?: string; segmentId?: string; templateId?: string; scheduledAt?: string; organizerId?: string }) =>
    apiFetch<Campaign>('/crm/campaigns', { method: 'POST', body: input }),
  getCampaign: (id: string) => apiFetch<Campaign>(`/crm/campaigns/${id}`),
  patchCampaign: (id: string, input: Record<string, unknown>) =>
    apiFetch<Campaign>(`/crm/campaigns/${id}`, { method: 'PATCH', body: input }),
  deleteCampaign: (id: string) => apiFetch<{ deleted: boolean }>(`/crm/campaigns/${id}`, { method: 'DELETE' }),
  scheduleCampaign: (id: string, scheduledAt: string | null) =>
    apiFetch<Campaign>(`/crm/campaigns/${id}/schedule`, { method: 'POST', body: { scheduledAt } }),
  previewCampaign: (id: string) => apiFetch<CampaignPreview>(`/crm/campaigns/${id}/preview`),
  sendCampaign: (id: string) => apiFetch<CampaignSendResult>(`/crm/campaigns/${id}/send`, { method: 'POST', body: {} }),
  campaignResults: (id: string) => apiFetch<CampaignResults>(`/crm/campaigns/${id}/results`),
  // Templates
  listTemplates: () => apiFetch<{ items: Template[] }>('/crm/templates'),
  createTemplate: (input: { name: string; kind: string; subject: string; bodyHtml?: string; organizerId?: string }) =>
    apiFetch<Template>('/crm/templates', { method: 'POST', body: input }),
  patchTemplate: (id: string, input: { name?: string; subject?: string; bodyHtml?: string; active?: boolean }) =>
    apiFetch<Template>(`/crm/templates/${id}`, { method: 'PATCH', body: input }),
  deleteTemplate: (id: string) => apiFetch<{ deleted: boolean }>(`/crm/templates/${id}`, { method: 'DELETE' }),
  // Supressões
  listSuppressions: () => apiFetch<{ items: Suppression[] }>('/crm/suppressions'),
  addSuppression: (input: { contactType: 'USER' | 'EMAIL'; userId?: string; email?: string; reason: string; source: string }) =>
    apiFetch<Suppression>('/crm/suppressions', { method: 'POST', body: input }),
  deleteSuppression: (id: string) => apiFetch<{ deleted: boolean }>(`/crm/suppressions/${id}`, { method: 'DELETE' }),
  // Automações
  listAutomations: () => apiFetch<{ items: AutomationRule[] }>('/crm/automations'),
  createAutomation: (input: { name: string; trigger: string; action: string; config: Record<string, unknown>; enabled?: boolean }) =>
    apiFetch<AutomationRule>('/crm/automations', { method: 'POST', body: input }),
  patchAutomation: (id: string, input: { name?: string; trigger?: string; action?: string; config?: Record<string, unknown>; enabled?: boolean }) =>
    apiFetch<AutomationRule>(`/crm/automations/${id}`, { method: 'PATCH', body: input }),
  deleteAutomation: (id: string) => apiFetch<{ deleted: boolean }>(`/crm/automations/${id}`, { method: 'DELETE' }),
  runAutomation: (id: string) => apiFetch<Record<string, unknown>>(`/crm/automations/${id}/run`, { method: 'POST', body: {} }),
  listAutomationRuns: () => apiFetch<{ items: AutomationRun[] }>('/crm/automations/runs'),
  processAutomationQueue: () => apiFetch<Record<string, unknown>>('/crm/automations/runs/process', { method: 'POST', body: {} }),
  // Recuperação
  listAbandonments: (organizerId?: string, limit = 50) =>
    apiFetch<{ items: Abandonment[]; total: number }>(`/crm/recovery/abandonments?limit=${limit}${organizerId ? `&organizerId=${organizerId}` : ''}`),
  sweepAbandonments: () => apiFetch<{ recorded: number; skipped: number }>('/crm/recovery/sweep', { method: 'POST', body: {} }),
  recoverAbandonment: (id: string, orderId: string, recoveredOrderId: string) =>
    apiFetch<Record<string, unknown>>(`/crm/recovery/abandonments/${id}/recover`, { method: 'POST', body: { orderId, recoveredOrderId } }),
  recoveryEligibility: (organizerId?: string, windowHours = 72) =>
    apiFetch<RecoveryEligibility>(`/crm/recovery/eligibility?windowHours=${windowHours}${organizerId ? `&organizerId=${organizerId}` : ''}`),
  recoveryMetrics: (organizerId?: string) =>
    apiFetch<RecoveryMetrics>(`/crm/recovery/metrics${organizerId ? `?organizerId=${organizerId}` : ''}`),
  // Analytics
  overview: (windowDays = 30, organizerId?: string) =>
    apiFetch<Overview>(`/crm/analytics/overview?windowDays=${windowDays}${organizerId ? `&organizerId=${organizerId}` : ''}`),
  reportsByOrganizer: () => apiFetch<{ items: Record<string, unknown>[]; basis: string }>('/crm/analytics/reports-by-organizer'),
  // Provedores
  listProviders: () => apiFetch<{ providers: ProviderStatus[] }>('/crm/providers'),
  checkProviders: () => apiFetch<ProviderConnectivity>('/crm/providers/check'),
};
