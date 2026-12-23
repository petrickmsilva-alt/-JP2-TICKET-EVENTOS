'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { crmApi, type Campaign, type CampaignPreview, type CampaignResults } from '../../lib/crm';
import { apiFetch } from '../../lib/api';
import { Section, ErrorBox, Notice, Loading, Empty, dateTime, BadgeTone } from './shared';

const KINDS = ['EVENT', 'ORGANIZER', 'SEGMENT', 'INSTITUTION'] as const;

interface EventOption { id: string; title: string; organizerId: string }
interface SegmentOption { id: string; name: string; kind: string }
interface TemplateOption { id: string; name: string }
interface OrganizerOption { id: string; legalName: string; tradeName: string | null }

function CampaignActions({ campaign, setError, setNotice, onChanged }: {
  campaign: Campaign; setError: (e: unknown) => void; setNotice: (n: string | null) => void; onChanged: () => void | Promise<void>;
}) {
  const [preview, setPreview] = useState<CampaignPreview | null>(null);
  const [results, setResults] = useState<CampaignResults | null>(null);
  const [previewError, setPreviewError] = useState<unknown>(null);
  const [resultsError, setResultsError] = useState<unknown>(null);
  const [scheduleLocal, setScheduleLocal] = useState('');
  const [busy, setBusy] = useState(false);

  async function loadPreview() {
    setPreviewError(null);
    try { setPreview(await crmApi.previewCampaign(campaign.id)); } catch (reason) { setPreviewError(reason); }
  }
  async function loadResults() {
    setResultsError(null);
    try { setResults(await crmApi.campaignResults(campaign.id)); } catch (reason) { setResultsError(reason); }
  }

  async function send() {
    if (!window.confirm(`Enviar a campanha "${campaign.name}" agora?`)) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await crmApi.sendCampaign(campaign.id);
      setNotice(`Campanha enviada: ${result.sent} sent, ${result.failed} failed, ${result.suppressed} suppressed (provider: ${result.provider}${result.providerReady ? '' : ' — NOT READY'}).`);
      await loadResults(); await onChanged();
    } catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }

  async function schedule() {
    setBusy(true); setError(null); setNotice(null);
    try {
      const updated = await crmApi.scheduleCampaign(campaign.id, scheduleLocal ? new Date(scheduleLocal).toISOString() : null);
      setNotice(`Campanha agendada (${updated.status}).`);
      setScheduleLocal(''); await onChanged();
    } catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!window.confirm(`Excluir a campanha "${campaign.name}"?`)) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await crmApi.deleteCampaign(campaign.id);
      setNotice(`Campanha "${campaign.name}" excluída.`);
      await onChanged();
    } catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }

  const readOnly = !['DRAFT', 'SCHEDULED', 'PAUSED'].includes(campaign.status);

  return (
    <div style={{ marginTop: 8 }}>
      <div className="actions" style={{ flexWrap: 'wrap' }}>
        <button className="secondary" type="button" onClick={() => void loadPreview()}>Prévia</button>
        <button className="secondary" type="button" onClick={() => void loadResults()}>Resultados</button>
        {!readOnly && <>
          <button type="button" disabled={busy} onClick={() => void send()}>Enviar agora</button>
          <button className="secondary" type="button" disabled={busy || !scheduleLocal} onClick={() => void schedule()}>Agendar</button>
          {campaign.scheduledAt && <button className="secondary" type="button" disabled={busy} onClick={() => void schedule()}>Desagendar</button>}
          <button className="secondary" type="button" disabled={busy} onClick={() => void remove()}>Excluir</button>
        </>}
      </div>
      <label style={{ display: 'block', margin: '8px 0 4px' }}>Agendar para<input type="datetime-local" value={scheduleLocal} onChange={(e) => setScheduleLocal(e.target.value)} /></label>
      {previewError ? <ErrorBox error={previewError} /> : null}
      {preview && <div className="card" style={{ margin: '8px 0 0', padding: 12 }}>
        <p className="muted" style={{ margin: 0 }}>Prévia do envio — destinatários: <strong>{preview.recipientsTotal}</strong> · elegíveis: <strong>{preview.recipientsEligible}</strong> · suprimidos: <strong>{preview.suppressed}</strong> · sem consentimento: <strong>{preview.noConsent}</strong></p>
        {preview.template && <p className="muted" style={{ margin: '6px 0 0' }}>Assunto: <strong>{preview.template.subject}</strong></p>}
      </div>}
      {resultsError ? <ErrorBox error={resultsError} /> : null}
      {results && <div className="card" style={{ margin: '8px 0 0', padding: 12 }}>
        <p className="muted" style={{ margin: 0 }}>Resultados — enviados: <strong>{results.sent}</strong> · entregues: <strong>{results.delivered}</strong> · abertos: <strong>{results.opened}</strong> · clicados: <strong>{results.clicked}</strong> · falhas: <strong>{results.failed}</strong> · suprimidos: <strong>{results.suppressed}</strong></p>
      </div>}
    </div>
  );
}

export function CrmCampaigns({ session }: { session: { permissions: string[] } }) {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  // form state
  const [name, setName] = useState('');
  const [kind, setKind] = useState<typeof KINDS[number]>('EVENT');
  const [eventId, setEventId] = useState('');
  const [organizerId, setOrganizerId] = useState('');
  const [segmentId, setSegmentId] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [scheduledLocal, setScheduledLocal] = useState('');
  // options
  const [events, setEvents] = useState<EventOption[]>([]);
  const [segments, setSegments] = useState<SegmentOption[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [organizers, setOrganizers] = useState<OrganizerOption[]>([]);

  const canRead = session.permissions.includes('crm.campaigns.read');
  const canManage = session.permissions.includes('crm.campaigns.manage');
  const canReadInternal = session.permissions.includes('events.read.internal');

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setCampaigns((await crmApi.listCampaigns()).items); }
    catch (reason) { setError(reason); }
    finally { setLoading(false); }
  }, []);

  const loadOptions = useCallback(async () => {
    if (canReadInternal) {
      const [evtList, orgList] = await Promise.allSettled([
        apiFetch<{ items: EventOption[] }>('/events?limit=100'),
        apiFetch<{ items: OrganizerOption[] }>('/organizers?limit=100'),
      ]);
      if (evtList.status === 'fulfilled') setEvents(evtList.value.items.map((e: EventOption) => ({ id: e.id, title: e.title, organizerId: e.organizerId })));
      if (orgList.status === 'fulfilled') setOrganizers(orgList.value.items);
    }
    const [segList, tplList] = await Promise.allSettled([crmApi.listSegments(), crmApi.listTemplates()]);
    if (segList.status === 'fulfilled') setSegments(segList.value.items.map((s) => ({ id: s.id, name: s.name, kind: s.kind })));
    if (tplList.status === 'fulfilled') setTemplates(tplList.value.items.map((t) => ({ id: t.id, name: t.name })));
  }, [canReadInternal]);

  useEffect(() => { void load(); void loadOptions(); }, [load, loadOptions]);

  async function create(formEvent: FormEvent) {
    formEvent.preventDefault();
    setBusy(true); setError(null); setNotice(null);
    try {
      const input: Record<string, unknown> = { name, kind };
      if (kind === 'EVENT') input.eventId = eventId;
      if (kind === 'ORGANIZER') input.organizerId = organizerId;
      if (kind === 'SEGMENT') input.segmentId = segmentId;
      if (templateId) input.templateId = templateId;
      if (scheduledLocal) input.scheduledAt = new Date(scheduledLocal).toISOString();
      const created = await crmApi.createCampaign(input as never);
      setNotice(`Campanha "${created.name}" criada (${created.status}).`);
      setShowForm(false); setName(''); setEventId(''); setOrganizerId(''); setSegmentId(''); setTemplateId(''); setScheduledLocal('');
      await load();
    } catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }

  const canCreate = canManage && (kind === 'EVENT' ? events.length > 0 : kind === 'SEGMENT' ? segments.length > 0 : kind === 'ORGANIZER' ? organizers.length > 0 : true);

  return (
    <Section id="crm-campaigns" title="Campanhas" subtitle="Campanhas por evento, organizador, segmento ou instituição" actions={<>
      {canManage && <button className="secondary" type="button" onClick={() => { setShowForm((v) => !v); setError(null); }}>{showForm ? 'Fechar' : 'Nova campanha'}</button>}
      <button className="secondary" type="button" onClick={() => void load()}>Atualizar</button>
    </>}>
      <ErrorBox error={error} />
      {notice && <Notice>{notice}</Notice>}
      {!canRead && <Empty what="Sem permissão de leitura de campanhas." />}
      {showForm && canManage && <form className="form-grid" onSubmit={create} style={{ marginBottom: 12 }}>
        <label>Nome<input value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={160} required /></label>
        <label>Tipo<select value={kind} onChange={(e) => setKind(e.target.value as typeof KINDS[number])}>{KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
        {kind === 'EVENT' && <label>Evento<select value={eventId} onChange={(e) => setEventId(e.target.value)} required>
          <option value="">Selecione…</option>{events.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
        </select></label>}
        {kind === 'ORGANIZER' && <label>Organizador<select value={organizerId} onChange={(e) => setOrganizerId(e.target.value)} required>
          <option value="">Selecione…</option>{organizers.map((o) => <option key={o.id} value={o.id}>{o.tradeName ?? o.legalName}</option>)}
        </select></label>}
        {kind === 'SEGMENT' && <label>Segmento<select value={segmentId} onChange={(e) => setSegmentId(e.target.value)} required>
          <option value="">Selecione…</option>{segments.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.kind})</option>)}
        </select></label>}
        <label>Template<select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
          <option value="">— nenhum —</option>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select></label>
        <label>Agendar para<input type="datetime-local" value={scheduledLocal} onChange={(e) => setScheduledLocal(e.target.value)} /></label>
        <button disabled={busy || !canCreate} type="submit">{busy ? 'Criando…' : 'Criar campanha'}</button>
      </form>}
      {loading && <Loading />}
      {!loading && campaigns.length === 0 && <Empty what="Nenhuma campanha cadastrada." />}
      {!loading && campaigns.length > 0 && <div className="table-wrap"><table className="table" style={{ width: '100%' }}>
        <thead><tr><th>Nome</th><th>Tipo</th><th>Status</th><th>Agendado</th><th>Atualizado</th><th>Ações</th></tr></thead>
        <tbody>{campaigns.map((campaign) => <>
          <tr key={campaign.id} onClick={() => setExpandedId(expandedId === campaign.id ? null : campaign.id)} style={{ cursor: 'pointer' }}>
            <td><strong>{campaign.name}</strong></td><td>{campaign.kind}</td><td><BadgeTone value={campaign.status} /></td><td>{dateTime(campaign.scheduledAt)}</td><td>{dateTime(campaign.updatedAt)}</td>
            <td onClick={(e) => e.stopPropagation()}>
              <button type="button" className="secondary" onClick={() => setExpandedId(expandedId === campaign.id ? null : campaign.id)}>{expandedId === campaign.id ? 'Fechar' : 'Detalhes'}</button>
            </td>
          </tr>
          {expandedId === campaign.id && <tr key={`${campaign.id}-details`}><td colSpan={6}>
            <CampaignActions campaign={campaign} setError={setError} setNotice={setNotice} onChanged={load} />
          </td></tr>}
        </>)}</tbody>
      </table></div>}
      {canRead && campaigns.length === 0 && !loading && <Empty what="Sem campanhas para exibir." />}
    </Section>
  );
}
