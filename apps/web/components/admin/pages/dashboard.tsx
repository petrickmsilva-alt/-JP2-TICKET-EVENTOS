'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useAdminData } from '../admin-context';
import { PageHeader } from '../page-header';
import { AdminDashboard } from '../../admin-dashboard';
import { PublicEventCard, type PublicEventView } from '../../views';
import { apiFetch } from '../../../lib/api';
import { adminErrorMessage } from '../../../lib/admin-errors';

/**
 * Central de comando — executive KPIs, next events, pending items and quick
 * actions. No full forms or tables: operational detail lives in the module pages.
 */
export function DashboardPage() {
  const { session } = useAdminData();

  return (
    <>
      <PageHeader
        eyebrow="Painel administrativo"
        title="Central de comando"
        description="Síntese executiva da operação. Os indicadores vêm da API e respeitam as permissões efetivas — fonte indisponível nunca vira zero fingido."
      />
      <div className="mp-quick-grid">
        <QuickAction href="/admin/events" label="Novo evento" detail="Criar rascunho a partir de organizador aprovado" />
        <QuickAction href="/admin/organizers" label="Revisar organizadores" detail="Validação e homologação" />
        <QuickAction href="/admin/finance" label="Repasses e conciliação" detail="Fila de repasse e conciliação" />
        <QuickAction href="/admin/audit" label="Consultar auditoria" detail="Trilha imutável de eventos" />
      </div>
      <AdminDashboard session={session} />
      <PublicLookup />
    </>
  );
}

function QuickAction({ href, label, detail }: { href: string; label: string; detail: string }) {
  return (
    <Link href={href} className="mp-quick-card">
      <strong>{label}</strong>
      <span>{detail}</span>
      <span className="mp-quick-cta" aria-hidden="true">→</span>
    </Link>
  );
}

/** Compact transparency lookup — the event card stays read-only and public. */
function PublicLookup() {
  const homologation = process.env.NEXT_PUBLIC_HOMOLOGACAO_MODE === 'true';
  const [slug, setSlug] = useState(homologation ? 'festival-masterplay-2027' : '');
  const [event, setEvent] = useState<PublicEventView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function findPublicEvent(eventForm: FormEvent) {
    eventForm.preventDefault();
    setBusy(true); setError(null); setEvent(null);
    try {
      setEvent(await apiFetch<PublicEventView>(`/public/events/${encodeURIComponent(slug)}`));
    } catch (reason) {
      setError(adminErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mp-admin-section mp-quick-lookup" aria-labelledby="public-title">
      <p className="mp-eyebrow">Transparência</p>
      <h2 id="public-title">Consultar evento publicado</h2>
      <p className="muted mp-admin-section-desc">Exibido com as mesmas fontes do catálogo público — nunca uma cópia inventada.</p>
      <form onSubmit={findPublicEvent} className="mp-form-grid">
        <label>Slug<input required maxLength={120} pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="evento-homologacao" value={slug} onChange={(e) => setSlug(e.target.value)} /></label>
        <button disabled={busy} type="submit">{busy ? 'Consultando…' : homologation ? 'Consultar evento' : 'Consultar sem sessão'}</button>
      </form>
      {error && <div className="mp-alert" role="alert">{error}</div>}
      {event && <PublicEventCard event={event} />}
    </section>
  );
}
