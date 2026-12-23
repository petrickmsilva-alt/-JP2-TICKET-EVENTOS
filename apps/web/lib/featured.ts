import { apiFetch } from './api';

export interface FeaturedEvent {
  id: string;
  title: string;
  slug: string;
  startsAt: string;
  isFeatured: boolean;
  featuredOrder: number | null;
  category: { code: string; name: string };
}

export function listFeatured(): Promise<{ items: FeaturedEvent[]; total: number }> {
  return apiFetch<{ items: FeaturedEvent[]; total: number }>('/marketing/featured');
}

export function setFeatured(eventId: string, input: { enabled: boolean; order?: number | undefined }): Promise<FeaturedEvent> {
  return apiFetch<FeaturedEvent>(`/marketing/featured/${encodeURIComponent(eventId)}`, {
    method: 'POST',
    body: { enabled: input.enabled, order: input.order },
  });
}
