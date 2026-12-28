import Link from 'next/link';

/**
 * Master PlayX brand mark — the official lockup artwork, shipped from the
 * Master PlayX Fotos archive at /media/brand/masterplayx-logo.webp.
 * The artwork is a transparent PNG/WebP (verified alpha channel) — it is
 * placed directly on the surface it sits on, never inside a synthetic white
 * or paper chip. None of the source artwork is redesigned, recolored or
 * distorted — it is only presented.
 */
export function MpBrand({ compact = false, ariaLabel = 'Master PlayX — Início' }: { compact?: boolean; ariaLabel?: string }) {
  return (
    <Link
      href="/"
      className={`mp-brand${compact ? ' mp-brand--compact' : ''}`}
      aria-label={ariaLabel}
    >
      <img
        className="mp-brand-logo"
        src="/media/brand/masterplayx-logo.webp"
        alt=""
        width={1200}
        height={630}
        loading="eager"
        decoding="async"
        sizes={compact ? '150px' : '220px'}
      />
    </Link>
  );
}
