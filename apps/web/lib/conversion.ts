/**
 * Conversion/tracking beacons for the public Vitrine (Fluxo I, Frente 7).
 * Fire-and-forget — never blocks UX or surfaces errors. No PII, no IPs.
 */
export function trackConversion(slug: string, kind: 'share' | 'checkout_start' | 'search', path?: string): void {
  try {
    if (typeof window === 'undefined') return;
    void fetch('/api/v1/public/marketing/visits', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        slug,
        kind,
        path: path ?? window.location.pathname,
      }),
      keepalive: true,
    }).catch(() => { /* Never surface tracker failures. */ });
  } catch { /* Never surface tracker failures. */ }
}
