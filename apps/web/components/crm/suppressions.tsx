'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { crmApi, type Suppression } from '../../lib/crm';
import { Section, ErrorBox, Notice, Loading, Empty, dateTime } from './shared';

const REASONS = ['unsubscribed', 'bounced', 'hard_bounce', 'consent_revoked', 'manual'];
const SOURCES = ['newsletter', 'campaign', 'bounce', 'manual'];

export function CrmSuppressions({ session }: { session: { permissions: string[] } }) {
  const [items, setItems] = useState<Suppression[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [contactType, setContactType] = useState<'USER' | 'EMAIL'>('EMAIL');
  const [email, setEmail] = useState('');
  const [userId, setUserId] = useState('');
  const [reason, setReason] = useState('manual');
  const [source, setSource] = useState('manual');
  const [busy, setBusy] = useState(false);

  const canManage = session.permissions.includes('crm.admin.manage');

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setItems((await crmApi.listSuppressions()).items); }
    catch (reason) { setError(reason); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { if (canManage) void load(); else setLoading(false); }, [load, canManage]);

  async function add(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null); setNotice(null);
    try {
      const input = contactType === 'USER'
        ? { contactType: 'USER' as const, userId: userId.trim(), reason, source }
        : { contactType: 'EMAIL' as const, email: email.trim(), reason, source };
      const created = await crmApi.addSuppression(input);
      setNotice(`Supressão criada para ${created.contactType === 'USER' ? `usuário` : created.email}.`);
      setEmail(''); setUserId('');
      await load();
    } catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }

  async function remove(item: Suppression) {
    if (!window.confirm(`Remover a supressão de ${item.email ?? item.userId ?? 'este contato'}?`)) return;
    setError(null); setNotice(null);
    try {
      await crmApi.deleteSuppression(item.id);
      setNotice('Supressão removida.');
      await load();
    } catch (reason) { setError(reason); }
  }

  if (!canManage) {
    return <Section id="crm-suppressions" title="Supressões" subtitle="Contatos excluídos de comunicações"><Empty what="Sem permissão de administração de supressões." /></Section>;
  }

  return (
    <Section id="crm-suppressions" title="Supressões" subtitle="Contatos suprimidos de comunicações (bounce, consentimento revogado, manual)" actions={<button className="secondary" type="button" onClick={() => void load()}>Atualizar</button>}>
      <ErrorBox error={error} />
      {notice && <Notice>{notice}</Notice>}
      <form className="form-grid" onSubmit={add} style={{ marginBottom: 12 }}>
        <label>Tipo<select value={contactType} onChange={(e) => setContactType(e.target.value as 'USER' | 'EMAIL')}>
          <option value="EMAIL">E-mail</option><option value="USER">Usuário</option>
        </select></label>
        {contactType === 'EMAIL'
          ? <label>E-mail<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254} /></label>
          : <label>ID do usuário<input value={userId} onChange={(e) => setUserId(e.target.value)} required placeholder="UUID" /></label>}
        <label>Motivo<select value={reason} onChange={(e) => setReason(e.target.value)}>{REASONS.map((r) => <option key={r} value={r}>{r}</option>)}</select></label>
        <label>Origem<select value={source} onChange={(e) => setSource(e.target.value)}>{SOURCES.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
        <button disabled={busy} type="submit">{busy ? 'Salvando…' : 'Suprimir'}</button>
      </form>
      {loading && <Loading />}
      {!loading && items.length === 0 && <Empty what="Nenhum contato suprimido." />}
      {!loading && items.length > 0 && <div className="table-wrap"><table className="table" style={{ width: '100%' }}>
        <thead><tr><th>Contato</th><th>Tipo</th><th>Motivo</th><th>Origem</th><th>Criado</th><th></th></tr></thead>
        <tbody>{items.map((item) => <tr key={item.id}>
          <td>{item.email ?? item.userId ?? '—'}</td><td>{item.contactType}</td><td>{item.reason}</td><td>{item.source}</td><td>{dateTime(item.createdAt)}</td>
          <td><button type="button" className="secondary" onClick={() => void remove(item)}>Remover</button></td>
        </tr>)}</tbody>
      </table></div>}
    </Section>
  );
}
