'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { crmApi, type AutomationRule, type AutomationRun } from '../../lib/crm';
import { Section, ErrorBox, Notice, Loading, Empty, dateTime, BadgeTone } from './shared';

const TRIGGERS = ['new_event_published', 'new_batch_available', 'price_change', 'event_near', 'order_created', 'order_cancelled', 'refund', 'favorite', 'campaign_started', 'segment_updated'];
const ACTIONS = ['create_campaign', 'send_email', 'schedule_communication', 'update_segment', 'record_interaction', 'generate_report'];

export function CrmAutomations({ session }: { session: { permissions: string[] } }) {
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState<string>('new_event_published');
  const [action, setAction] = useState<string>('create_campaign');
  const [campaignName, setCampaignName] = useState('');
  const [daysBefore, setDaysBefore] = useState('7');
  const [leadHours, setLeadHours] = useState('24');
  const [segmentId, setSegmentId] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [busy, setBusy] = useState(false);

  const canRead = session.permissions.includes('crm.automations.read');
  const canManage = session.permissions.includes('crm.automations.manage');

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [ruleList, runList] = await Promise.allSettled([crmApi.listAutomations(), crmApi.listAutomationRuns()]);
      if (ruleList.status === 'fulfilled') setRules(ruleList.value.items);
      if (runList.status === 'fulfilled') setRuns(runList.value.items);
    } catch (reason) { setError(reason); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { if (canRead) void load(); else setLoading(false); }, [load, canRead]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null); setNotice(null);
    try {
      const config: Record<string, unknown> = {};
      if (action === 'create_campaign') config.campaignName = campaignName;
      if (action === 'schedule_communication') { config.campaignName = campaignName; config.leadHours = Number(leadHours); }
      if (action === 'update_segment' && segmentId) config.segmentId = segmentId;
      if (action === 'send_email' && templateId) config.templateId = templateId;
      if (trigger === 'event_near') config.daysBefore = Number(daysBefore);
      const created = await crmApi.createAutomation({ name, trigger, action, config });
      setNotice(`Automação "${created.name}" criada (${created.trigger} → ${created.action}).`);
      setShowForm(false); setName(''); setCampaignName(''); setSegmentId(''); setTemplateId('');
      await load();
    } catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }

  async function toggle(rule: AutomationRule) {
    setError(null); setNotice(null);
    try {
      const updated = await crmApi.patchAutomation(rule.id, { enabled: !rule.enabled });
      setNotice(`Automação "${updated.name}" ${updated.enabled ? 'ativada' : 'desativada'}.`);
      await load();
    } catch (reason) { setError(reason); }
  }

  async function runNow(rule: AutomationRule) {
    setError(null); setNotice(null);
    try {
      const result = await crmApi.runAutomation(rule.id);
      setNotice(`Automação "${rule.name}" disparada (${String(result.status ?? 'ok')}).`);
      await load();
    } catch (reason) { setError(reason); }
  }

  async function remove(rule: AutomationRule) {
    if (!window.confirm(`Excluir a automação "${rule.name}"?`)) return;
    setError(null); setNotice(null);
    try {
      await crmApi.deleteAutomation(rule.id);
      setNotice(`Automação "${rule.name}" excluída.`);
      await load();
    } catch (reason) { setError(reason); }
  }

  async function processQueue() {
    setError(null); setNotice(null);
    try {
      const result = await crmApi.processAutomationQueue();
      setNotice(`Fila processada: ${String(result.processed ?? 0)} execução(ões) processada(s).`);
      await load();
    } catch (reason) { setError(reason); }
  }

  if (!canRead) {
    return <Section id="crm-automations" title="Automações" subtitle="Fluxos dispara/acao"><Empty what="Sem permissão de leitura de automações." /></Section>;
  }

  return (
    <Section id="crm-automations" title="Automações comerciais" subtitle="Regras de disparo (evento publicado, perto do evento, pedido, etc.)" actions={<>
      {canManage && <button className="secondary" type="button" onClick={() => { setShowForm((v) => !v); setError(null); }}>{showForm ? 'Fechar' : 'Nova automação'}</button>}
      {canManage && <button className="secondary" type="button" onClick={() => void processQueue()}>Processar fila</button>}
      <button className="secondary" type="button" onClick={() => void load()}>Atualizar</button>
    </>}>
      <ErrorBox error={error} />
      {notice && <Notice>{notice}</Notice>}
      {showForm && canManage && <form className="form-grid" onSubmit={create} style={{ marginBottom: 12 }}>
        <label>Nome<input value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={120} required /></label>
        <label>Gatilho<select value={trigger} onChange={(e) => setTrigger(e.target.value)}>{TRIGGERS.map((t) => <option key={t} value={t}>{t}</option>)}</select></label>
        <label>Ação<select value={action} onChange={(e) => setAction(e.target.value)}>{ACTIONS.map((a) => <option key={a} value={a}>{a}</option>)}</select></label>
        {(action === 'create_campaign' || action === 'schedule_communication') && <label>Nome da campanha<input value={campaignName} onChange={(e) => setCampaignName(e.target.value)} minLength={2} maxLength={160} required /></label>}
        {action === 'schedule_communication' && <label>Lead time (horas)<input type="number" min={1} max={720} value={leadHours} onChange={(e) => setLeadHours(e.target.value)} required /></label>}
        {trigger === 'event_near' && <label>Dias antes<input type="number" min={1} max={365} value={daysBefore} onChange={(e) => setDaysBefore(e.target.value)} required /></label>}
        {action === 'update_segment' && <label>ID do segmento<input value={segmentId} onChange={(e) => setSegmentId(e.target.value)} placeholder="UUID (opcional)" /></label>}
        {action === 'send_email' && <label>ID do template<input value={templateId} onChange={(e) => setTemplateId(e.target.value)} placeholder="UUID (opcional)" /></label>}
        <button disabled={busy} type="submit">{busy ? 'Criando…' : 'Criar automação'}</button>
      </form>}
      {loading && <Loading />}
      {!loading && rules.length === 0 && <Empty what="Nenhuma automação cadastrada." />}
      {!loading && rules.length > 0 && <div className="table-wrap"><table className="table" style={{ width: '100%' }}>
        <thead><tr><th>Nome</th><th>Gatilho → Ação</th><th>Config</th><th>Status</th><th>Atualizado</th><th></th></tr></thead>
        <tbody>{rules.map((rule) => <tr key={rule.id}>
          <td><strong>{rule.name}</strong></td>
          <td>{rule.trigger} → {rule.action}</td>
          <td><small className="muted">{JSON.stringify(rule.config)}</small></td>
          <td><BadgeTone value={rule.enabled ? 'enabled' : 'disabled'} /></td>
          <td>{dateTime(rule.updatedAt)}</td>
          <td><div className="actions">
            {canManage && <>
              <button type="button" className="secondary" onClick={() => void toggle(rule)}>{rule.enabled ? 'Desativar' : 'Ativar'}</button>
              <button type="button" className="secondary" onClick={() => void runNow(rule)}>Executar</button>
              <button type="button" className="secondary" onClick={() => void remove(rule)}>Excluir</button>
            </>}
          </div></td>
        </tr>)}</tbody>
      </table></div>}
      {runs.length > 0 && <div style={{ marginTop: 14 }}>
        <h3 style={{ margin: '0 0 4px', fontSize: '.95rem' }}>Execuções recentes</h3>
        <div className="table-wrap"><table className="table" style={{ width: '100%' }}>
          <thead><tr><th>ID</th><th>Gatilho</th><th>Ação</th><th>Status</th><th>Tentativas</th><th>Erro</th><th>Iniciado</th></tr></thead>
          <tbody>{runs.slice(0, 20).map((run) => <tr key={run.id}>
            <td><small>{run.id.slice(0, 8)}</small></td><td>{run.trigger}</td><td>{run.action}</td><td><BadgeTone value={run.status} /></td><td>{run.attemptCount}</td><td>{run.errorCode ?? '—'}</td><td>{dateTime(run.startedAt)}</td>
          </tr>)}</tbody>
        </table></div>
      </div>}
    </Section>
  );
}
