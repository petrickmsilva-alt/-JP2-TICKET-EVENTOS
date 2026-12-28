'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError, apiFetch } from '../lib/api';

/**
 * Gerenciamento de eventos — cria rascunhos via API (POST /events) e integra as
 * ações de fluxo (submit/approve/publish/suspend) com RBAC do servidor — ocultar
 * botões no front NÃO é controle de acesso; a API decide. Nenhuma decisão é
 * assumida pelo front: a aprovação/publicação é sempre confirmada pelo servidor.
 */

interface OrganizerRef {
  id: string;
  legalName: string;
  tradeName: string | null;
  status: string;
}

interface ManagedEvent {
  id: string;
  title: string;
  slug: string;
  status: string;
  revision: number;
  version: number;
  startsAt: string;
  isFictitious?: boolean;
}

interface Props {
  session: SessionResponse;
  organizers: OrganizerRef[];
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const issues = error.problem.issues?.length
      ? ` — ${error.problem.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}`
      : '';
    return `${error.problem.detail}${issues} [${error.problem.code}]`;
  }
  return error instanceof Error ? error.message : 'Erro inesperado';
}

const STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Rascunho', PENDING_APPROVAL: 'Pendente', APPROVED: 'Aprovado',
  PUBLISHED: 'Publicado', SUSPENDED: 'Suspenso', CANCELLED: 'Cancelado', FINISHED: 'Encerrado',
};

export function EventManager({ session, organizers }: Props) {
  const canRead = session.permissions.includes('events.read.internal');
  const canCreate = session.permissions.includes('events.create');
  const canSubmit = session.permissions.includes('events.submit');
  const canApprove = session.permissions.includes('events.approve');
  const canPublish = session.permissions.includes('events.publish');
  const canSuspend = session.permissions.includes('events.suspend');

  const [events, setEvents] = useState<ManagedEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Create form state
  const [organizerId, setOrganizerId] = useState('');
  const [categoryCode, setCategoryCode] = useState('ESPORTES');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [salesStartsAt, setSalesStartsAt] = useState('');
  const [venueName, setVenueName] = useState('');
  const [venueCity, setVenueCity] = useState('Goiânia');
  const [venueState, setVenueState] = useState('GO');
  const [timezone, setTimezone] = useState('America/Sao_Paulo');
  const [sectorName, setSectorName] = useState('Geral');
  const [sectorCapacity, setSectorCapacity] = useState('500');
  const [ticketName, setTicketName] = useState('Ingresso Geral');
  const [ticketPriceBrl, setTicketPriceBrl] = useState('50,00');
  const [batchName, setBatchName] = useState('Lote 1');
  const [batchPriceBrl, setBatchPriceBrl] = useState('50,00');
  const [batchQuantity, setBatchQuantity] = useState('500');
  const [batchStartsAt, setBatchStartsAt] = useState('');
  const [suspendReasons, setSuspendReasons] = useState<Record<string, string>>({});
  const [showForm, setShowForm] = useState(false);
  const [wizardStep, setWizardStep] = useState(1);
  const [categoryOptions, setCategoryOptions] = useState<{ code: string; name: string }[]>([]);

  // Fetch the category list (public, no session required) for the wizard datalist.
  useEffect(() => {
    if (!showForm) return;
    let active = true;
    void import('../lib/marketplace').then((lib) => lib.fetchMarketplaceCategories())
      .then((result) => {
        if (active) setCategoryOptions(result.items.map((item) => ({ code: item.code, name: item.name })));
      })
      .catch(() => { /* The datalist is a convenience; the field remains editable. */ });
    return () => { active = false; };
  }, [showForm]);

  const canManageEvent = canSubmit || canApprove || canPublish || canSuspend;

  const load = useCallback(async () => {
    if (!canRead) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    try {
      const result = await apiFetch<{ items: ManagedEvent[] }>('/events?limit=50');
      setEvents(result.items);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, [canRead]);

  useEffect(() => { void load(); }, [load]);

  const approvedOrganizers = useMemo(
    () => organizers.filter((o) => o.status === 'APPROVED'),
    [organizers],
  );
  useEffect(() => {
    if (!organizerId && approvedOrganizers.length > 0) {
      const first = approvedOrganizers[0];
      if (first) setOrganizerId(first.id);
    }
  }, [approvedOrganizers, organizerId]);

  async function act(event: ManagedEvent, action: 'submit' | 'approve' | 'publish' | 'suspend') {
    setError(null); setNotice(null); setBusy(event.id);
    try {
      const revision = event.revision;
      let body: Record<string, unknown>;
      let permission: string;
      if (action === 'suspend') {
        const reason = (suspendReasons[event.id] ?? '').trim();
        if (reason.length < 3) { setError('Informe o motivo da suspensão (mínimo 3 caracteres).'); setBusy(null); return; }
        body = { note: reason, version: event.version };
        permission = 'events.suspend';
      } else {
        body = { revision, version: event.version };
        permission = action === 'submit' ? 'events.submit' : action === 'approve' ? 'events.approve' : 'events.publish';
      }
      if (!session.permissions.includes(permission)) { setError('Você não tem permissão para esta ação.'); setBusy(null); return; }
      const key = crypto.randomUUID();
      await apiFetch(`/events/${encodeURIComponent(event.id)}/${action}`, {
        method: 'POST',
        body,
        headers: { 'idempotency-key': key },
      });
      setNotice(`Evento "${event.title}" ${action === 'submit' ? 'submetido à aprovação' : action === 'approve' ? 'aprovado' : action === 'publish' ? 'publicado' : 'suspenso'}.`);
      if (action === 'suspend') setSuspendReasons((reasons) => ({ ...reasons, [event.id]: '' }));
      await load();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(null);
    }
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    setError(null); setNotice(null);

    const price = Number(ticketPriceBrl.replace(',', '.'));
    const batchPrice = Number(batchPriceBrl.replace(',', '.'));
    if (!organizerId) { setError('Selecione um organizador aprovado.'); return; }
    if (!title.trim()) { setError('Informe o nome do evento.'); return; }
    if (!startsAt) { setError('Informe a data e hora de início.'); return; }
    if (!salesStartsAt) { setError('Informe a data de início das vendas.'); return; }
    if (!venueName.trim() || !venueCity.trim() || !venueState.trim()) { setError('Informe o local (nome/cidade/estado).'); return; }
    if (!Number.isFinite(price) || price < 0) { setError('Informe um preço válido (ex.: 50,00).'); return; }
    if (!Number.isFinite(batchPrice) || batchPrice < 0) { setError('Informe um preço de lote válido.'); return; }
    const capacity = Number(sectorCapacity);
    if (!Number.isInteger(capacity) || capacity < 1) { setError('Informe a capacidade do setor.'); return; }
    const quantity = Number(batchQuantity);
    if (!Number.isInteger(quantity) || quantity < 1) { setError('Informe o total de ingressos do lote.'); return; }
    const batchStart = batchStartsAt || salesStartsAt;

    setBusy('create');
    try {
      const idempotencyKey = crypto.randomUUID();
      const payload = {
        organizerId,
        categoryCode: categoryCode.trim().toUpperCase(),
        title: title.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        startsAt: new Date(startsAt).toISOString(),
        salesStartsAt: new Date(salesStartsAt).toISOString(),
        timezone: timezone.trim() || 'America/Sao_Paulo',
        currencyCode: 'BRL',
        venue: {
          name: venueName.trim(),
          addressSnapshot: {},
          city: venueCity.trim(),
          state: venueState.trim().toUpperCase(),
          countryCode: 'BR',
          timezone: timezone.trim() || 'America/Sao_Paulo',
        },
        sectors: [{
          name: sectorName.trim() || 'Geral',
          sortOrder: 0,
          capacity,
          ticketTypes: [{
            name: ticketName.trim() || 'Ingresso Geral',
            basePriceCents: Math.round(price * 100),
            minQuantityPerOrder: 1,
            batches: [{
              name: batchName.trim() || 'Lote 1',
              priceCents: Math.round(batchPrice * 100),
              totalQuantity: quantity,
              salesStartsAt: new Date(batchStart).toISOString(),
            }],
          }],
        }],
      };
      await apiFetch<{ id?: string }>('/events', {
        method: 'POST',
        body: payload,
        headers: { 'idempotency-key': idempotencyKey },
      });
      setNotice(`Evento "${title.trim()}" criado como rascunho.`);
      setTitle(''); setDescription(''); setStartsAt(''); setSalesStartsAt(''); setBatchStartsAt('');
      setShowForm(false);
      setWizardStep(1);
      await load();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(null);
    }
  }

  if (!canRead) return null;

  return (
    <section id="events" className="mp-admin-section mp-events-panel" aria-labelledby="events-title">
      <div className="section-heading">
        <h2 id="events-title">Eventos no escopo</h2>
        {canCreate && !showForm && <button type="button" onClick={() => setShowForm(true)}>+ Criar evento</button>}
      </div>
      {error && <p className="mp-alert" role="alert">{error}</p>}
      {notice && <p className="mp-notice" role="status">{notice}</p>}
      {loading ? (
        <p className="muted">Carregando eventos…</p>
      ) : events.length === 0 ? (
        <p className="muted">Nenhum evento no seu escopo.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Evento</th><th>Status</th><th>Data</th><th>Revisão / versão</th>{canManageEvent && <th>Ações</th>}</tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id}>
                  <td>
                    {event.title}
                    {event.isFictitious && <span className="badge">homologação</span>}
                    <small>{event.slug}</small>
                  </td>
                  <td><span className="badge">{STATUS_LABEL[event.status] ?? event.status}</span></td>
                  <td>{new Date(event.startsAt).toLocaleString('pt-BR')}</td>
                  <td>{event.revision} / {event.version}</td>
                  {canManageEvent && (
                    <td className="actions">
                      {event.status === 'DRAFT' && canSubmit && (
                        <button type="button" disabled={busy === event.id} onClick={() => void act(event, 'submit')}>Submeter</button>
                      )}
                      {event.status === 'PENDING_APPROVAL' && canApprove && (
                        <button type="button" disabled={busy === event.id} onClick={() => void act(event, 'approve')}>Aprovar</button>
                      )}
                      {event.status === 'APPROVED' && canPublish && (
                        <button type="button" disabled={busy === event.id} onClick={() => void act(event, 'publish')}>Publicar</button>
                      )}
                      {event.status === 'PUBLISHED' && canSuspend && (
                        <div className="suspend-row">
                          <input
                            className="suspend-reason"
                            value={suspendReasons[event.id] ?? ''}
                            onChange={(e) => setSuspendReasons((reasons) => ({ ...reasons, [event.id]: e.target.value }))}
                            maxLength={2000}
                            placeholder="Motivo da suspensão (mín. 3 caracteres)"
                            aria-label={`Motivo da suspensão de ${event.title}`}
                          />
                          <button type="button" className="secondary" disabled={busy === event.id} onClick={() => void act(event, 'suspend')}>Suspender</button>
                        </div>
                      )}
                      {!canSubmit && !canApprove && !canPublish && !canSuspend && <span className="muted">Somente leitura</span>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canCreate && showForm && (
        <form onSubmit={create} className="mp-wizard" aria-labelledby="create-title">
          <div className="mp-wizard-head">
            <h3 id="create-title">Criar evento (rascunho)</h3>
            <button type="button" className="secondary" onClick={() => { setShowForm(false); setWizardStep(1); }}>Fechar</button>
          </div>
          <ol className="mp-wizard-steps" aria-label="Etapas de criação">
            {[1, 2, 3, 4].map((step) => (
              <li key={step} className={step === wizardStep ? 'is-active' : step < wizardStep ? 'is-done' : ''} aria-current={step === wizardStep ? 'step' : undefined}>
                <span aria-hidden="true">{step}</span>
                <small>{['Tipo e categoria', 'Informações', 'Ingressos e lotes', 'Revisão'][step - 1]}</small>
              </li>
            ))}
          </ol>

          {wizardStep === 1 && (
            <div className="mp-wizard-body">
              <h4>Categoria e organizador</h4>
              <label>Organizador aprovado
                <select value={organizerId} onChange={(e) => setOrganizerId(e.target.value)} required>
                  {approvedOrganizers.length === 0 && <option value="">Nenhum organizador aprovado</option>}
                  {approvedOrganizers.map((o) => <option key={o.id} value={o.id}>{o.tradeName ?? o.legalName}</option>)}
                </select>
              </label>
              <p className="muted">Somente organizadores com status APPROVED podem criar eventos (a API recusa os demais).</p>
              <label>Categoria (código backend)
                <input required maxLength={80} list="mp-category-codes" value={categoryCode} onChange={(e) => setCategoryCode(e.target.value)} placeholder="ex.: ESPORTES" />
                <datalist id="mp-category-codes">
                  {categoryOptions.map((option) => <option key={option.code} value={option.code}>{option.name}</option>)}
                </datalist>
              </label>
            </div>
          )}

          {wizardStep === 2 && (
            <div className="mp-wizard-body">
              <h4>Informações gerais</h4>
              <label>Nome do evento<input required maxLength={180} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="ex.: Corrida Cerrado Run" /></label>
              <label>Descrição<textarea rows={3} maxLength={10000} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
              <label>Início<input type="datetime-local" required value={startsAt} onChange={(e) => setStartsAt(e.target.value)} /></label>
              <label>Início das vendas<input type="datetime-local" required value={salesStartsAt} onChange={(e) => setSalesStartsAt(e.target.value)} /></label>
              <label>Local (nome)<input required maxLength={160} value={venueName} onChange={(e) => setVenueName(e.target.value)} placeholder="ex.: Arena Cerrado Run" /></label>
              <label>Cidade<input required maxLength={120} value={venueCity} onChange={(e) => setVenueCity(e.target.value)} /></label>
              <label>Estado (sigla)<input required maxLength={2} value={venueState} onChange={(e) => setVenueState(e.target.value)} /></label>
              <label>Fuso horário<input required maxLength={64} value={timezone} onChange={(e) => setTimezone(e.target.value)} /></label>
            </div>
          )}

          {wizardStep === 3 && (
            <div className="mp-wizard-body">
              <h4>Ingressos e lotes</h4>
              <label>Setor<input required maxLength={120} value={sectorName} onChange={(e) => setSectorName(e.target.value)} /></label>
              <label>Capacidade do setor<input inputMode="numeric" required maxLength={7} value={sectorCapacity} onChange={(e) => setSectorCapacity(e.target.value)} /></label>
              <label>Ingresso (nome)<input required maxLength={120} value={ticketName} onChange={(e) => setTicketName(e.target.value)} /></label>
              <label>Preço do ingresso (R$)<input inputMode="decimal" required maxLength={12} value={ticketPriceBrl} onChange={(e) => setTicketPriceBrl(e.target.value)} placeholder="50,00" /></label>
              <label>Lote (nome)<input required maxLength={120} value={batchName} onChange={(e) => setBatchName(e.target.value)} /></label>
              <label>Preço do lote (R$)<input inputMode="decimal" required maxLength={12} value={batchPriceBrl} onChange={(e) => setBatchPriceBrl(e.target.value)} placeholder="50,00" /></label>
              <label>Quantidade do lote<input inputMode="numeric" required maxLength={7} value={batchQuantity} onChange={(e) => setBatchQuantity(e.target.value)} /></label>
              <label>Início das vendas do lote (vazio = inicia com as vendas do evento)<input type="datetime-local" value={batchStartsAt} onChange={(e) => setBatchStartsAt(e.target.value)} /></label>
              <p className="muted"><strong>Lacuna de backend registrada:</strong> imagens e materiais, formulários de participantes e divulgação não têm suporte no contrato de criação. Publicação acontece depois no fluxo de revisão/aprovação — esta etapa cria o rascunho, não publica.</p>
            </div>
          )}

          {wizardStep === 4 && (
            <div className="mp-wizard-body">
              <h4>Revisão</h4>
              <dl className="mp-wizard-review">
                <div><dt>Organizador</dt><dd>{approvedOrganizers.find((o) => o.id === organizerId)?.tradeName ?? approvedOrganizers.find((o) => o.id === organizerId)?.legalName ?? '—'}</dd></div>
                <div><dt>Categoria</dt><dd>{categoryCode || '—'}</dd></div>
                <div><dt>Evento</dt><dd>{title || '—'}</dd></div>
                <div><dt>Local</dt><dd>{venueName || '—'} · {venueCity}/{venueState}</dd></div>
                <div><dt>Início</dt><dd>{startsAt || '—'}</dd></div>
                <div><dt>Vendas</dt><dd>{salesStartsAt || '—'}</dd></div>
                <div><dt>Setor</dt><dd>{sectorName} · capacidade {sectorCapacity}</dd></div>
                <div><dt>Ingresso</dt><dd>{ticketName} · {ticketPriceBrl}</dd></div>
                <div><dt>Lote</dt><dd>{batchName} · {batchPriceBrl} · {batchQuantity} unid.</dd></div>
              </dl>
              <p className="muted">O rascunho é criado no servidor e segue o fluxo <strong>submit → approve → publish</strong> para ir ao ar. Nenhuma publicação automática.</p>
            </div>
          )}

          <div className="mp-wizard-actions">
            {wizardStep > 1 && (
              <button type="button" className="secondary" onClick={() => setWizardStep((step) => step - 1)}>← Voltar</button>
            )}
            {wizardStep < 4 ? (
              <button type="button" onClick={() => setWizardStep((step) => step + 1)}>Próximo →</button>
            ) : (
              <button type="submit" disabled={busy === 'create' || approvedOrganizers.length === 0}>{busy === 'create' ? 'Criando…' : 'Criar rascunho'}</button>
            )}
            <button type="button" className="secondary" onClick={() => { setShowForm(false); setWizardStep(1); }}>Cancelar</button>
          </div>
        </form>
      )}
    </section>
  );
}
