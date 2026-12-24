import Link from 'next/link';

/**
 * Master PlayX brand mark — original vector geometry (no external logo assets).
 * The mark is a bold "play" device: a paper-white card with an amber pulse that
 * moves like a route through space. Used in header, hero and footer.
 */
export function MpBrandMark({ size = 38 }: { size?: number }) {
  return (
    <span
      className="mp-brand-mark"
      style={{ width: size, height: size, fontSize: size * 0.28 }}
      aria-hidden="true"
    >
      <svg width={size * 0.62} height={size * 0.62} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M5.5 4.8c0-1.05 1.15-1.68 2.06-1.13l12 7.4a1.33 1.33 0 0 1 0 2.36l-12 7.4c-0.91.55-2.06-0.08-2.06-1.13V4.8Z"
          fill="currentColor"
        />
        <path d="M9.2 20.7 22 12l-8.9-6.3" stroke="#0c0f16" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

export function MpWordmark() {
  return (
    <span className="mp-brand-text">
      <span className="mp-brand-name">Master PlayX</span>
      <span className="mp-brand-tag">Experiências</span>
    </span>
  );
}

export function MpBrand({ compact = false, ariaLabel = 'Master PlayX — Início' }: { compact?: boolean; ariaLabel?: string }) {
  return (
    <Link href="/" className="mp-brand" aria-label={ariaLabel}>
      <MpBrandMark size={compact ? 34 : 38} />
      {!compact && <MpWordmark />}
    </Link>
  );
}
