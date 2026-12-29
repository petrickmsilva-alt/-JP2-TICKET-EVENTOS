import type { ReactNode } from 'react';

/**
 * Shared admin building blocks — honest states only:
 * loading renders skeletons, empty renders an empty card, errors carry a retry.
 * Nothing in this file invents data or status; it only presents what callers give it.
 */

/* ---------------- Status pill ---------------- */

const POSITIVE = new Set(['PUBLISHED', 'APPROVED', 'ACTIVE', 'PAID', 'SETTLED', 'VALID', 'COMPLETE', 'COMPLETED', 'SENT', 'DELIVERED', 'PASSED', 'READY', 'CONFIRMED', 'RECOVERED', 'OK', 'ENABLE']);
const WARNING = new Set(['PENDING', 'PENDING_APPROVAL', 'PENDING_VALIDATION', 'PENDING_REVIEW', 'QUEUED', 'PROCESSING', 'PARTIAL', 'REQUIRES_ACTION', 'MANUAL_REVIEW', 'DRAFT', 'SCHEDULED', 'OVERDUE', 'AWAITING', 'UNDER_REVIEW']);
const DANGER = new Set(['REJECTED', 'FAILED', 'CANCELLED', 'SUSPENDED', 'BLOCKED', 'EXPIRED', 'ERROR', 'DISABLED', 'REVOKED']);

export type PillTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

export function pillToneFor(status: string | null | undefined): PillTone {
  const s = (status ?? '').trim().toUpperCase();
  if (!s) return 'neutral';
  if (POSITIVE.has(s)) return 'success';
  if (WARNING.has(s)) return 'warning';
  if (DANGER.has(s)) return 'danger';
  return 'info';
}

export function StatusPill({ status, labels }: { status: string | null | undefined; labels?: Record<string, string> }) {
  const tone = pillToneFor(status);
  const key = (status ?? '').trim().toUpperCase();
  const label = labels?.[status ?? ''] ?? labels?.[key] ?? (status ?? '—');
  return <span className={`mp-pill mp-pill--${tone}`}>{label}</span>;
}

/* ---------------- KPI card ---------------- */

export function KpiCard({ label, value, sub, tone }: {
  label: string;
  value: ReactNode;
  sub?: ReactNode | undefined;
  tone?: 'success' | 'warning' | 'danger' | 'accent' | 'neutral' | undefined;
}) {
  return (
    <div className={`mp-kpi${tone ? ` mp-kpi--${tone}` : ''}`}>
      <p className="mp-kpi-label">{label}</p>
      <p className="mp-kpi-value">{value}</p>
      {sub ? <p className="mp-kpi-sub">{sub}</p> : null}
    </div>
  );
}

/* ---------------- Empty state ---------------- */

export function EmptyState({ title, description, hint }: { title: string; description?: string | undefined; hint?: string | undefined }) {
  return (
    <div className="mp-empty" role="status">
      <svg className="mp-empty-icon" viewBox="0 0 24 24" width="34" height="34" aria-hidden="true">
        <path d="M4 7h16v13H4z M4 7l2-4h12l2 4 M9 12h6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <h3 className="mp-empty-title">{title}</h3>
      {description ? <p className="mp-empty-desc">{description}</p> : null}
      {hint ? <p className="mp-empty-hint">{hint}</p> : null}
    </div>
  );
}

/* ---------------- Loading skeleton ---------------- */

export function LoadingState({ label }: { label?: string | undefined }) {
  return (
    <div className="mp-loading" role="status" aria-live="polite">
      <span className="sr-only">{label ?? 'Carregando…'}</span>
      <div className="mp-skeleton mp-skeleton--title" aria-hidden="true" />
      <div className="mp-skeleton mp-skeleton--row" aria-hidden="true" />
      <div className="mp-skeleton mp-skeleton--row" aria-hidden="true" />
      <div className="mp-skeleton mp-skeleton--row mp-skeleton--short" aria-hidden="true" />
    </div>
  );
}

export function SkeletonRows({ rows = 3 }: { rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="mp-skeleton mp-skeleton--row" aria-hidden="true" />
      ))}
    </>
  );
}

/* ---------------- Error alert ---------------- */

export function ErrorAlert({ message, onRetry }: { message: string; onRetry?: (() => void) | undefined }) {
  return (
    <div className="mp-alert mp-alert--with-action" role="alert">
      <div className="mp-alert-body">
        <p className="mp-alert-text">{message}</p>
      </div>
      {onRetry ? (
        <button type="button" className="mp-alert-retry" onClick={onRetry}>Tentar novamente</button>
      ) : null}
    </div>
  );
}

/* ---------------- Section kicker / head ---------------- */

export function SectionHead({ eyebrow, title, description, actions, headingId }: {
  eyebrow?: string | undefined;
  title: string;
  description?: string | undefined;
  actions?: ReactNode | undefined;
  headingId?: string | undefined;
}) {
  return (
    <div className="mp-admin-section-head">
      <div className="mp-admin-section-head-text">
        {eyebrow ? <p className="mp-eyebrow">{eyebrow}</p> : null}
        <h2 id={headingId} className="mp-admin-section-title">{title}</h2>
        {description ? <p className="mp-admin-section-desc">{description}</p> : null}
      </div>
      {actions ? <div className="mp-admin-section-actions">{actions}</div> : null}
    </div>
  );
}
