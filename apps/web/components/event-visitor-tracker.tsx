'use client';

import { useEffect, useRef } from 'react';

interface EventVisitorTrackerProps {
  slug: string;
}

/**
 * Fires a single beacon per browser session per event to record campaign
 * visit attribution. Fire-and-forget — never blocks UX, never surfaces errors.
 */
export function EventVisitorTracker({ slug }: EventVisitorTrackerProps) {
  const keyRef = useRef<string>(`jp2.mkt.visit.${slug}`);
  useEffect(() => {
    try {
      if (typeof window === 'undefined') return;
      const url = new URL(window.location.href);
      const utmCampaign = url.searchParams.get('utm_campaign');
      const utmSource = url.searchParams.get('utm_source');
      const utmMedium = url.searchParams.get('utm_medium');
      const utmTerm = url.searchParams.get('utm_term');
      const utmContent = url.searchParams.get('utm_content');
      const hasCampaign = Boolean(utmCampaign || utmSource || utmMedium || utmTerm || utmContent);
      if (!hasCampaign) return;
      const dedupeKey = keyRef.current;
      if (window.sessionStorage.getItem(dedupeKey)) return;
      window.sessionStorage.setItem(dedupeKey, '1');

      let referrerHost = null;
      try {
        referrerHost = document.referrer ? new URL(document.referrer).hostname : null;
      } catch { /* Unparseable referrer is ignored. */ }

      void fetch('/api/v1/public/marketing/visits', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          slug,
          path: window.location.pathname,
          referrerHost,
          utmSource: utmSource ?? undefined,
          utmMedium: utmMedium ?? undefined,
          utmCampaign: utmCampaign ?? undefined,
          utmTerm: utmTerm ?? undefined,
          utmContent: utmContent ?? undefined,
        }),
        keepalive: true,
      }).catch(() => { /* Never surface tracker failures. */ });
    } catch { /* Never surface tracker failures. */ }
  }, [slug]);

  return null;
}
