'use client';

import { useState, type ReactNode } from 'react';
import { ApiError } from '../../lib/api';

export function errorOf(error: unknown): string {
  if (error instanceof ApiError) return `${error.problem.detail} [${error.problem.code}]`;
  return error instanceof Error ? error.message : 'Erro inesperado';
}

export function money(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '—';
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
}

export function dateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

export function dateOnly(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('pt-BR');
}

export function BadgeTone({ value }: { value: string | null | undefined }) {
  const state = (value ?? '').toUpperCase();
  const positive = ['SENT', 'DELIVERED', 'ACTIVE', 'APPROVED', 'PUBLISHED', 'PAID', 'RECOVERED', 'CLICKED', 'OPENED', 'ENABLED', 'SENDING', 'READY', 'OK', 'ACTIVE'].includes(state);
  const warning = ['DRAFT', 'SCHEDULED', 'PENDING', 'QUEUED', 'PROCESSING', 'PAUSED', 'FAILED', 'PARTIAL', 'RETRY', 'SENDING'].includes(state);
  const tone = positive ? 'active' : warning ? 'warning' : '';
  return <span className={`badge ${tone}`}>{state || '—'}</span>;
}

export function Section({ id, title, subtitle, actions, children, defaultOpen = true }: {
  id: string; title: string; subtitle?: string | undefined; actions?: ReactNode; children: ReactNode; defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="card" aria-labelledby={`${id}-title`}>
      <div className="section-heading" style={{ alignItems: 'flex-start' }}>
        <div>
          <h2 id={`${id}-title`} style={{ margin: 0 }}>{title}</h2>
          {subtitle && <p className="muted" style={{ margin: '4px 0 0' }}>{subtitle}</p>}
        </div>
        <div className="actions">
          {actions}
          <button className="secondary" type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-controls={`${id}-body`}>
            {open ? 'Recolher' : 'Expandir'}
          </button>
        </div>
      </div>
      {open && <div id={`${id}-body`} style={{ marginTop: 12 }}>{children}</div>}
    </section>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return <p className="notice" role="status">{children}</p>;
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className="alert" role="alert">{errorOf(error)}</p>;
}

export function Loading() {
  return <p className="muted">Carregando…</p>;
}

export function Empty({ what }: { what: string }) {
  return <p className="muted">{what}</p>;
}
