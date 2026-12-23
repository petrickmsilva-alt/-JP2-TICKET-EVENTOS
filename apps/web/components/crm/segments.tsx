'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { crmApi, type Segment } from '../../lib/crm';
import { Section, ErrorBox, Loading, Empty, dateOnly, BadgeTone } from './shared';

const KINDS = ['frequent_buyer', 'occasional_buyer', 'interest_category', 'favored', 'city_buyer', 'value_band', 'previous_event', 'campaign_audience', 'inactive'];

function emptyFilters(kind: string): Record<string, unknown> {
  switch (kind) {
    case 'interest_category': return { categoryCode: '' };
    case 'city_buyer': return { city: '' };
    case 'value_band': return { bandMinCents: 0, bandMaxCents: 0 };
    case 'previous_event': return { days: 90 };
    case 'campaign_audience': return { campaignCode: '' };
    case 'inactive': return { days: 180 };
    default: return {};
  }
}

function filterFields(kind: string, value: Record<string, unknown>, onChange: (key: string, v: unknown) => void) {
  switch (kind) {
    case 'interest_category': return <label>Categoria<input value={String(value.categoryCode ?? '')} onChange={(e) => onChange('categoryCode', e.target.value.toUpperCase())} maxLength={80} required placeholder="CONCERTO" /></label>;
    case 'city_buyer': return <label>Cidade<input value={String(value.city ?? '')} onChange={(e) => onChange('city', e.target.value)} maxLength={120} required placeholder="São Paulo" /></label>;
    case 'value_band': return <>
      <label>Mínimo (R$)<input type="number" min={0} value={String(((value.bandMinCents as number | undefined) ?? 0) / 100)} onChange={(e) => onChange('bandMinCents', Math.round(Number(e.target.value) * 100))} required /></label>
      <label>Máximo (R$)<input type="number" min={0} value={String(((value.bandMaxCents as number | undefined) ?? 0) / 100)} onChange={(e) => onChange('bandMaxCents', Math.round(Number(e.target.value) * 100))} required /></label>
    </>;
    case 'previous_event': return <label>Dias<input type="number" min={1} max={3650} value={String(value.days ?? 90)} onChange={(e) => onChange('days', Number(e.target.value))} required /></label>;
    case 'campaign_audience': return <label>Código da campanha<input value={String(value.campaignCode ?? '')} onChange={(e) => onChange('campaignCode', e.target.value.toUpperCase())} maxLength={64} required placeholder="JP2-CAMPAIGN" /></label>;
    case 'inactive': return <label>Dias sem compra<input type="number" min={1} max={3650} value={String(value.days ?? 180)} onChange={(e) => onChange('days', Number(e.target.value))} required /></label>;
    default: return null;
  }
}

export function CrmSegments({ session }: { session: { permissions: string[] } }) {
  const [segments, setSegments] = useState<Segment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<string>('frequent_buyer');
  const [filters, setFilters] = useState<Record<string, unknown>>(emptyFilters('frequent_buyer'));
  const [busy, setBusy] = useState(false);

  const canRead = session.permissions.includes('crm.segments.read');
  const canManage = session.permissions.includes('crm.segments.manage');

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setSegments((await crmApi.listSegments()).items); }
    catch (reason) { setError(reason); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  function changeKind(next: string) { setKind(next); setFilters(emptyFilters(next)); }

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null); setNotice(null);
    try {
      const created = await crmApi.createSegment({ name, kind, filters });
      setNotice(`Segmento "${created.name}" criado com ${created.memberCount} membros.`);
      setShowForm(false); setName(''); setFilters(emptyFilters(kind));
      await load();
    } catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }

  async function toggleStatus(segment: Segment) {
    setError(null); setNotice(null);
    try {
      const next = segment.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
      await crmApi.patchSegment(segment.id, { status: next });
      setNotice(`Segmento "${segment.name}" ${next === 'ACTIVE' ? 'ativado' : 'pausado'}.`);
      await load();
    } catch (reason) { setError(reason); }
  }

  async function recompute(segment: Segment) {
    setError(null); setNotice(null);
    try {
      const updated = await crmApi.recomputeSegment(segment.id);
      setNotice(`Segmento "${updated.name}" recomputado: ${updated.memberCount} membros.`);
      await load();
    } catch (reason) { setError(reason); }
  }

  async function remove(segment: Segment) {
    if (!window.confirm(`Excluir o segmento "${segment.name}"?`)) return;
    setError(null); setNotice(null);
    try {
      await crmApi.deleteSegment(segment.id);
      setNotice(`Segmento "${segment.name}" excluído.`);
      await load();
    } catch (reason) { setError(reason); }
  }

  return (
    <Section id="crm-segments" title="Segmentos de clientes" subtitle="Segmentos derivados das ações de compra, interesse e fãs" actions={<>
      {canManage && <button className="secondary" type="button" onClick={() => { setShowForm((v) => !v); setError(null); }}>{showForm ? 'Fechar' : 'Novo segmento'}</button>}
      <button className="secondary" type="button" onClick={() => void load()}>Atualizar</button>
    </>}>
      <ErrorBox error={error} />
      {notice && <p className="notice" role="status">{notice}</p>}
      {!canRead && <Empty what="Sem permissão de leitura de segmentos." />}
      {showForm && canManage && <form className="form-grid" onSubmit={create} style={{ marginBottom: 12 }}>
        <label>Nome<input value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={120} required /></label>
        <label>Tipo<select value={kind} onChange={(e) => changeKind(e.target.value)}>{KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
        {filterFields(kind, filters, (key, value) => setFilters((prev) => ({ ...prev, [key]: value })))}
        <button disabled={busy} type="submit">{busy ? 'Criando…' : 'Criar segmento'}</button>
      </form>}
      {loading && <Loading />}
      {!loading && segments.length === 0 && <Empty what="Nenhum segmento cadastrado." />}
      {!loading && segments.length > 0 && <div className="table-wrap"><table className="table" style={{ width: '100%' }}>
        <thead><tr><th>Nome</th><th>Tipo</th><th>Membros</th><th>Status</th><th>Atualizado</th><th>Ações</th></tr></thead>
        <tbody>{segments.map((segment) => <tr key={segment.id}>
          <td><strong>{segment.name}</strong><small className="muted">{JSON.stringify(segment.filters)}</small></td>
          <td>{segment.kind}</td><td>{segment.memberCount}</td><td><BadgeTone value={segment.status} /></td><td>{dateOnly(segment.updatedAt)}</td>
          <td><div className="actions">
            {canManage && <>
              <button type="button" className="secondary" onClick={() => void recompute(segment)}>Recomputar</button>
              <button type="button" className="secondary" onClick={() => void toggleStatus(segment)}>{segment.status === 'ACTIVE' ? 'Pausar' : 'Ativar'}</button>
              <button type="button" className="secondary" onClick={() => void remove(segment)}>Excluir</button>
            </>}
          </div></td>
        </tr>)}</tbody>
      </table></div>}
    </Section>
  );
}
