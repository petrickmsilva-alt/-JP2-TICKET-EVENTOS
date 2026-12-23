import type { MetadataRoute } from 'next';
import { fetchSitemapEvents, fetchCategoriesServer } from '../lib/marketplace';

export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = process.env.WEB_ORIGIN ?? process.env.APP_ORIGIN ?? 'http://localhost:3000';
  const entries: MetadataRoute.Sitemap = [
    { url: origin, changeFrequency: 'daily', priority: 1 },
    { url: `${origin}/favoritos`, changeFrequency: 'weekly', priority: 0.2 },
  ];
  try {
    const [events, categories] = await Promise.all([fetchSitemapEvents(500), fetchCategoriesServer()]);
    for (const event of events?.items ?? []) {
      entries.push({
        url: `${origin}/eventos/${event.slug}`,
        lastModified: event.startsAt,
        changeFrequency: 'weekly',
        priority: event.isFeatured ? 0.9 : 0.7,
      });
    }
    for (const category of categories?.items ?? []) {
      entries.push({
        url: `${origin}/categorias/${category.code}`,
        changeFrequency: 'weekly',
        priority: 0.6,
      });
    }
  } catch {
    // Sitemap remains valid without dynamic content.
  }
  return entries;
}
