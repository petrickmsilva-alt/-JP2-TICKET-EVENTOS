import type { PublicCatalogEvent } from './public-catalog';

/** Server-only public event fetch for metadata/JSON-LD. Never leaks PII or credentials. */
export async function fetchPublicEventServer(slug: string): Promise<PublicCatalogEvent | null> {
  const configured = process.env.API_PROXY_URL ?? process.env.API_INTERNAL_URL;
  if (!configured) return null;
  try {
    const target = new URL(configured);
    const response = await fetch(new URL(`/api/v1/public/events/${encodeURIComponent(slug)}`, target), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
      next: { revalidate: 60 },
    });
    if (!response.ok) return null;
    return await response.json() as PublicCatalogEvent;
  } catch {
    return null;
  }
}
