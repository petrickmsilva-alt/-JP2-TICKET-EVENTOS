'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { crmApi, type Template } from '../../lib/crm';
import { Section, ErrorBox, Notice, Loading, Empty, dateOnly, BadgeTone } from './shared';

const KINDS = ['transactional', 'marketing'];

export function CrmTemplates({ session }: { session: { permissions: string[] } }) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState('transactional');
  const [subject, setSubject] = useState('');
  const [bodyHtml, setBodyHtml] = useState('');
  const [busy, setBusy] = useState(false);

  const canRead = session.permissions.includes('crm.campaigns.read');
  const canManage = session.permissions.includes('crm.campaigns.manage');

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setTemplates((await crmApi.listTemplates()).items); }
    catch (reason) { setError(reason); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null); setNotice(null);
    try {
      const created = await crmApi.createTemplate({ name, kind, subject, ...(bodyHtml ? { bodyHtml } : {}) });
      setNotice(`Template "${created.name}" criado.`);
      setShowForm(false); setName(''); setSubject(''); setBodyHtml('');
      await load();
    } catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }

  async function toggleActive(template: Template) {
    setError(null); setNotice(null);
    try {
      const updated = await crmApi.patchTemplate(template.id, { active: !template.active });
      setNotice(`Template "${updated.name}" ${updated.active ? 'ativado' : 'desativado'}.`);
      await load();
    } catch (reason) { setError(reason); }
  }

  async function remove(template: Template) {
    if (!window.confirm(`Excluir o template "${template.name}"?`)) return;
    setError(null); setNotice(null);
    try {
      await crmApi.deleteTemplate(template.id);
      setNotice(`Template "${template.name}" excluído.`);
      await load();
    } catch (reason) { setError(reason); }
  }

  return (
    <Section id="crm-templates" title="Templates de e-mail" subtitle="Modelos transacionais e de marketing" actions={<>
      {canManage && <button className="secondary" type="button" onClick={() => { setShowForm((v) => !v); setError(null); }}>{showForm ? 'Fechar' : 'Novo template'}</button>}
      <button className="secondary" type="button" onClick={() => void load()}>Atualizar</button>
    </>}>
      <ErrorBox error={error} />
      {notice && <Notice>{notice}</Notice>}
      {!canRead && <Empty what="Sem permissão de leitura de templates." />}
      {showForm && canManage && <form className="form-grid" onSubmit={create} style={{ marginBottom: 12 }}>
        <label>Nome<input value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={160} required /></label>
        <label>Tipo<select value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
        <label>Assunto<input value={subject} onChange={(e) => setSubject(e.target.value)} minLength={2} maxLength={200} required /></label>
        <label>Corpo HTML (opcional)<textarea rows={4} value={bodyHtml} onChange={(e) => setBodyHtml(e.target.value)} maxLength={40_000} /></label>
        <button disabled={busy} type="submit">{busy ? 'Criando…' : 'Criar template'}</button>
      </form>}
      {loading && <Loading />}
      {!loading && templates.length === 0 && <Empty what="Nenhum template cadastrado." />}
      {!loading && templates.length > 0 && <div className="table-wrap"><table className="table" style={{ width: '100%' }}>
        <thead><tr><th>Nome</th><th>Tipo</th><th>Assunto</th><th>Ativo</th><th>Atualizado</th><th>Ações</th></tr></thead>
        <tbody>{templates.map((template) => <tr key={template.id}>
          <td><strong>{template.name}</strong></td>
          <td>{template.kind}</td><td>{template.subject}</td>
          <td><BadgeTone value={template.active ? 'active' : 'inactive'} /></td>
          <td>{dateOnly(template.updatedAt)}</td>
          <td><div className="actions">
            {canManage && <>
              <button type="button" className="secondary" onClick={() => void toggleActive(template)}>{template.active ? 'Desativar' : 'Ativar'}</button>
              <button type="button" className="secondary" onClick={() => void remove(template)}>Excluir</button>
            </>}
          </div></td>
        </tr>)}</tbody>
      </table></div>}
    </Section>
  );
}
