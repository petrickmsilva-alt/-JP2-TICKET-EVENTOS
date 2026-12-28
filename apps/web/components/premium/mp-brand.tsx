import Link from 'next/link';

/**
 * Master PlayX brand mark — the official lockup artwork, shipped from the
 * Master PlayX Fotos archive at /media/brand/masterplayx-logo.webp.
 * The artwork is rendered inside a paper-tinted chip so the silver wordmark and
 * dark shield stay legible on the dark premium canvas. None of the source
 * artwork is redesigned, recolored or distorted — it is only presented.
 */
export function MpBrand({ compact = false, ariaLabel = 'Master PlayX — Início' }: { compact?: boolean; ariaLabel?: string }) {
  return (
    <Link
      href="/"
      className={`mp-brand${compact ? ' mp-brand--compact' : ''}`}
      aria-label={ariaLabel}
    >
      <span className="mp-brand-chip">
        <img
          className="mp-brand-logo"
          src="/media/brand/masterplayx-logo.webp"
          alt=""
          width={1200}
          height={630}
          loading="eager"
          decoding="async"
          sizes={compact ? '150px' : '210px'}
        />
      </span>
    </Link>
  );
}
