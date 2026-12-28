'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { apiFetch, ApiError } from '../lib/api';
import {
  createEvent, listOwnEvents, listOwnOrganizers, publishEvent, suspendEvent, updateEvent,
  type CreateEventPayload,
  type PortalEvent, type PortalOrganizer,
} from '../lib/portal';
import { FinancePanel } from './finance-panel';
import { AccountSection } from './account-section';
import { OnboardingSection } from './onboarding-section';

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return `${error.problem.detail} [${error.problem.code}]`;
  return error instanceof Error ? error.message : 'Erro inesperado';
}

function localDateTime(value: string): string {
  // Convert ISO datetime to a <input type="datetime-local"> value (local time).
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Rascunho', PENDING_APPROVAL: 'Aguardando revisão', APPROVED: 'Aprovado',
  PUBLISHED: 'Publicado', SUSPENDED: 'Suspenso', CANCELLED: 'Cancelado', FINISHED: 'Encerrado',
};

export function OrganizerPortal() {
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [organizers, setOrganizers] = useState<PortalOrganizer[]>([]);
  const [events, setEvents] = useState<PortalEvent[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<PortalEvent | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editStartsAt, setEditStartsAt] = useState('');
  const [editEndsAt, setEditEndsAt] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [createTitle, setCreateTitle] = useState('');
  const [createDescription, setCreateDescription] = useState('');
  const [createStartsAt, setCreateStartsAt] = useState('');
  const [createEndsAt, setCreateEndsAt] = useState('');
  const [createSalesStartsAt, setCreateSalesStartsAt] = useState('');
  const [createVenueName, setCreateVenueName] = useState('');
  const [createVenueCity, setCreateVenueCity] = useState('');
  const [createVenueState, setCreateVenueState] = useState('');
  const [createCategoryCode, setCreateCategoryCode] = useState('GENERAL');
  const [createPriceBrl, setCreatePriceBrl] = useState('50.00');
  const [createQuantity, setCreateQuantity] = useState('100');
  const idempotencyKeys = useRef(new Map<string, string>());

  const keyFor = (fingerprint: string) => {
    let key = idempotencyKeys.current.get(fingerprint);
    if (!key) { key = crypto.randomUUID(); idempotencyKeys.current.set(fingerprint, key); }
    return key;
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await apiFetch<SessionResponse>('/auth/session');
      setSession(result);
      const [orgList, evtList] = await Promise.all([listOwnOrganizers(), listOwnEvents()]);
      setOrganizers(orgList.items);
      setEvents(evtList.items);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const busy = (key: string) => busyKey === key;

  async function refreshEvents() {
    const list = await listOwnEvents();
    setEvents(list.items);
  }

  async function publish(event: PortalEvent) {
    setBusyKey(event.id); setError(null); setNotice(null);
    try {
      await publishEvent(event.id, { revision: event.revision, version: event.version }, keyFor(`publish:${event.id}:${event.version}`));
      setNotice(`Evento "${event.title}" publicado.`);
      idempotencyKeys.current.delete(`publish:${event.id}:${event.version}`);
      await refreshEvents();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusyKey(null); }
  }

  async function suspend(event: PortalEvent, note: string) {
    setBusyKey(event.id); setError(null); setNotice(null);
    try {
      await suspendEvent(event.id, { note, version: event.version }, keyFor(`suspend:${event.id}:${event.version}`));
      setNotice(`Evento "${event.title}" suspenso.`);
      idempotencyKeys.current.delete(`suspend:${event.id}:${event.version}`);
      await refreshEvents();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusyKey(null); }
  }

  function startEdit(event: PortalEvent) {
    setEditing(event);
    setEditTitle(event.title);
    setEditDescription(event.description ?? '');
    setEditStartsAt(localDateTime(event.startsAt));
    setEditEndsAt(event.endsAt ? localDateTime(event.endsAt) : '');
  }

  async function submitEdit(event: PortalEvent, formEvent: FormEvent) {
    formEvent.preventDefault();
    setError(null); setNotice(null); setBusyKey(event.id);
    try {
      await updateEvent(event.id, {
        title: editTitle,
        description: editDescription || null,
        startsAt: new Date(editStartsAt).toISOString(),
        endsAt: editEndsAt ? new Date(editEndsAt).toISOString() : null,
        version: event.version,
      }, keyFor(`edit:${event.id}:${event.version}:${editTitle}`));
      setNotice('Evento atualizado.');
      idempotencyKeys.current.delete(`edit:${event.id}:${event.version}:${editTitle}`);
      setEditing(null);
      await refreshEvents();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusyKey(null); }
  }

  async function submitCreate(formEvent: FormEvent) {
    formEvent.preventDefault();
    setError(null); setNotice(null); setBusyKey('create');
    const organizer = organizers.find(() => true);
    if (!organizer) { setError('Nenhum organizador encontrado nesta conta.'); setBusyKey(null); return; }
    if (!createTitle || !createStartsAt || !createSalesStartsAt || !createVenueName || !createVenueCity || !createVenueState) {
      setError('Preencha título, data de início, início das vendas, local, cidade e estado.'); setBusyKey(null); return;
    }
    const priceCents = Math.round(Number(createPriceBrl.replace(',', '.')) * 100);
    const totalQuantity = Number(createQuantity);
    if (!Number.isFinite(priceCents) || priceCents < 0) { setError('Preço inválido.'); setBusyKey(null); return; }
    if (!Number.isInteger(totalQuantity) || totalQuantity < 1) { setError('Quantidade inválida.'); setBusyKey(null); return; }
    const payload: CreateEventPayload = {
      organizerId: organizer.id,
      categoryCode: createCategoryCode.trim().toUpperCase() || 'GENERAL',
      title: createTitle,
      description: createDescription || undefined,
      startsAt: new Date(createStartsAt).toISOString(),
      endsAt: createEndsAt ? new Date(createEndsAt).toISOString() : null,
      salesStartsAt: new Date(createSalesStartsAt).toISOString(),
      timezone: 'America/Sao_Paulo',
      currencyCode: 'BRL',
      venue: {
        name: createVenueName, addressSnapshot: { synthetic: false }, city: createVenueCity, state: createVenueState,
        countryCode: 'BR', capacityTotal: totalQuantity, timezone: 'America/Sao_Paulo',
      },
      sectors: [{
        name: 'Geral', description: 'Setor principal', capacity: totalQuantity, sortOrder: 0,
        ticketTypes: [{
          name: 'Inteira', description: 'Ingresso geral', basePriceCents: priceCents,
          minQuantityPerOrder: 1, maxQuantityPerOrder: 10, transferable: false,
          batches: [{
            name: 'Lote único', priceCents, totalQuantity,
            salesStartsAt: new Date(createSalesStartsAt).toISOString(),
          }],
        }],
      }],
    };
    try {
      const created = await createEvent(payload, keyFor('create-event'));
      idempotencyKeys.current.delete('create-event');
      await refreshEvents();
      setNotice(`Evento "${created.title}" criado como rascunho. Para publicá-lo, encaminhe para aprovação interna (o criador não pode aprovar o próprio evento).`);
      setShowCreate(false);
      setCreateTitle(''); setCreateDescription(''); setCreateStartsAt(''); setCreateEndsAt('');
      setCreateSalesStartsAt(''); setCreateVenueName(''); setCreateVenueCity(''); setCreateVenueState('');
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusyKey(null); }
  }

  if (loading) return <main className="container" style={{ width: "min(1180px, calc(100% - 32px))", padding: "26px 0 64px" }}><p className="mp-notice" role="status">Carregando área do organizador…</p></main>;
  const isSelfCreatedOrEdited = (event: PortalEvent) => Boolean(session && (
    event.createdBy?.id === session.user.id || event.lastModifiedBy?.id === session.user.id
  ));

  if (!session) return <main className="container" style={{ width: "min(1180px, calc(100% - 32px))", padding: "26px 0 64px" }}>
    <nav className="mp-organizer-nav" aria-label="Navegação"><Link href="/">Catálogo</Link></nav>
    <section className="mp-organizer-section"><h1>Área do organizador</h1><p className="muted">Faça login para acessar a gestão do seu evento.</p><Link className="mp-btn" href="/">Voltar ao catálogo</Link></section>
  </main>;

  const profileList = [...new Set(session.roles.map((role) => role.profileType))];

  return <main className="container" style={{ width: "min(1180px, calc(100% - 32px))", padding: "26px 0 64px" }}>
    <nav className="mp-organizer-nav" aria-label="Navegação"><Link href="/">Catálogo</Link><Link href="/organizador" aria-current="page">Área do organizador</Link><Link href="/checkin">Check-in</Link><Link href="/admin">Administração</Link><Link href="/ingressos">Meus ingressos</Link></nav>
    <header className="mp-organizer-hero">
      <p className="mp-eyebrow">Master PlayX · Organizador</p>
      <h1>Gestão do organizador</h1>
      <p>{session.user.fullName} · {session.user.email}</p>
      <div className="badges">{profileList.map((profile) => <span className="badge" key={profile}>{profile}</span>)}</div>
    </header>

    {error && <p className="mp-alert" role="alert">{error}</p>}
    {notice && <p className="mp-notice" role="status">{notice}</p>}

    <section className="mp-organizer-section" aria-labelledby="organizers-title">
      <div className="mp-admin-section-head"><div><h2 id="organizers-title">Organizadores</h2></div>
        <button className="secondary" disabled={busy('create')} onClick={() => { setShowCreate((value) => !value); setError(null); setNotice(null); }}>{showCreate ? 'Fechar' : 'Novo evento'}</button>
      </div>
      {organizers.length === 0 ? <p className="muted">Nenhum organizador vinculado a esta conta.</p> : <div className="table-wrap"><table><thead><tr><th>Organizador</th><th>Status</th><th>Versão</th></tr></thead><tbody>
        {organizers.map((organizer) => <tr key={organizer.id}><td><strong>{organizer.tradeName ?? organizer.legalName}</strong><small>{organizer.legalName}</small></td><td>{organizer.status}</td><td>{organizer.version}</td></tr>)}
      </tbody></table></div>}
    </section>

    <OnboardingSection session={session} organizers={organizers} />
    <AccountSection session={session} organizers={organizers} />
    <FinancePanel session={session} organizers={organizers} events={events} />
    {showCreate && <section className="mp-organizer-section" aria-labelledby="create-title">
      <h2 id="create-title">Criar evento</h2>
      <form className="mp-form-grid" onSubmit={submitCreate}>
        <label>Título<input value={createTitle} onChange={(event) => setCreateTitle(event.target.value)} maxLength={180} required /></label>
        <label>Descrição<textarea rows={2} value={createDescription} onChange={(event) => setCreateDescription(event.target.value)} maxLength={10000} /></label>
        <label>Início das vendas<input type="datetime-local" value={createSalesStartsAt} onChange={(event) => setCreateSalesStartsAt(event.target.value)} required /></label>
        <label>Início do evento<input type="datetime-local" value={createStartsAt} onChange={(event) => setCreateStartsAt(event.target.value)} required /></label>
        <label>Término do evento<input type="datetime-local" value={createEndsAt} onChange={(event) => setCreateEndsAt(event.target.value)} /></label>
        <label>Local<input value={createVenueName} onChange={(event) => setCreateVenueName(event.target.value)} required maxLength={160} placeholder="Nome do local" /></label>
        <label>Cidade<input value={createVenueCity} onChange={(event) => setCreateVenueCity(event.target.value)} required maxLength={120} /></label>
        <label>Estado<input value={createVenueState} onChange={(event) => setCreateVenueState(event.target.value)} required minLength={2} maxLength={120} placeholder="GO" /></label>
        <label>Categoria<input value={createCategoryCode} onChange={(event) => setCreateCategoryCode(event.target.value)} minLength={2} maxLength={80} placeholder="GENERAL" /></label>
        <label>Preço (R$)<input value={createPriceBrl} onChange={(event) => setCreatePriceBrl(event.target.value)} required inputMode="decimal" /></label>
        <label>Quantidade<input type="number" min={1} max={10000000} value={createQuantity} onChange={(event) => setCreateQuantity(event.target.value)} required /></label>

        <button disabled={busy('create')} type="submit">{busy('create') ? 'Criando…' : 'Criar evento'}</button>
      </form>
    </section>}

    <section aria-labelledby="events-title">
      <div className="mp-admin-section-head"><h2 id="events-title">Seus eventos</h2><p>{events.length} {events.length === 1 ? 'evento' : 'eventos'}</p></div>
      {events.length === 0 ? <section className="mp-catalog-empty"><h2>Nenhum evento cadastrado ainda</h2><p className="muted">Clique em “Novo evento” para criar o primeiro.</p></section> : <div className="mp-organizer-grid">
        {events.map((event) => <article className="mp-ev" key={event.id}>
          <div className="mp-ev-banner">
            <time dateTime={event.startsAt}>{new Date(event.startsAt).toLocaleString('pt-BR', { dateStyle: 'full', timeStyle: 'short' })}</time>
          </div>
          <div className="mp-ev-body">
            <span className="mp-ev-cat">{event.category?.name ?? 'Evento'}</span>
            <h2 className="mp-ev-title">{event.title}</h2>
            <p className="mp-ev-meta">{event.venue.name}, {event.venue.city}/{event.venue.state}</p>
            <p className="mp-ev-meta" style={{ fontSize: '0.78rem' }}>Revisão {event.revision} · Versão {event.version} · {event.sectors.length} setor(es)</p>
          </div>
          <div className="mp-ev-foot">
            <span className={`badge ${event.status === 'PUBLISHED' ? 'active' : 'warning'}`}>{STATUS_LABEL[event.status] ?? event.status}</span>
          </div>
          <div className="mp-organizer-actions" style={{ padding: '0 18px 18px' }}>
            <Link className="mp-btn mp-btn--outline" href={`/eventos/${event.slug}`}>Página pública →</Link>
          </div>
          <div className="mp-organizer-actions" style={{ padding: '0 18px 18px', borderTop: '1px solid var(--mp-line)', paddingTop: 14 }}>
            {['DRAFT', 'SUSPENDED'].includes(event.status) && (
              <button
                disabled={busy(event.id) || isSelfCreatedOrEdited(event)}
                title={isSelfCreatedOrEdited(event) ? 'Você criou ou editou este evento; a publicação exige aprovação interna (segregação de funções).' : undefined}
                onClick={() => void publish(event)}
              >Publicar</button>
            )}
            {['APPROVED', 'PUBLISHED'].includes(event.status) && <button className="secondary" disabled={busy(event.id)} onClick={() => { const note = window.prompt('Motivo da suspensão (mínimo 3 caracteres):'); if (note) void suspend(event, note); }}>Suspender</button>}
            {['DRAFT', 'SUSPENDED'].includes(event.status) && <button className="secondary" onClick={() => startEdit(event)}>Editar</button>}
          </div>
          {isSelfCreatedOrEdited(event) && ['DRAFT', 'SUSPENDED'].includes(event.status) && <p className="muted">Este evento foi criado ou editado por você. A publicação exige aprovação interna para preservar a segregação de funções (criador não aprova). Envie para aprovação interna para publicá-lo.</p>}
          {editing?.id === event.id && <form className="mp-form-grid" style={{ padding: '16px 18px', borderTop: '1px solid var(--mp-line)' }} onSubmit={(formEvent) => void submitEdit(event, formEvent)}>
            <label>Título<input value={editTitle} onChange={(editEvent) => setEditTitle(editEvent.target.value)} required maxLength={180} /></label>
            <label>Descrição<textarea rows={2} value={editDescription} onChange={(editEvent) => setEditDescription(editEvent.target.value)} maxLength={10000} /></label>
            <label>Início<input type="datetime-local" value={editStartsAt} onChange={(editEvent) => setEditStartsAt(editEvent.target.value)} required /></label>
            <label>Término<input type="datetime-local" value={editEndsAt} onChange={(editEvent) => setEditEndsAt(editEvent.target.value)} /></label>
            <div className="mp-organizer-actions"><button disabled={busy(event.id)} type="submit">Salvar</button><button className="secondary" type="button" onClick={() => setEditing(null)}>Cancelar</button></div>
          </form>}
        </article>)}
      </div>}
    </section>
  </main>;
}
