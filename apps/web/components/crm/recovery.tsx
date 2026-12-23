'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { crmApi, type Abandonment, type RecoveryEligibility, type RecoveryMetrics } from '../../lib/crm';
import { Section, ErrorBox, Notice, Loading, Empty, dateTime, money, BadgeTone } from './shared';

export function CrmRecovery({ session }: { session: { permissions: string[] } }) {
  const [abandonments, setAbandonments] = useState<Abandonment[]>([]);
  const [metrics, setMetrics] = useState<RecoveryMetrics | null>(null);
  const [eligibility, setEligibility] = useState<RecoveryEligibility | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [windowHours, setWindowHours] = useState('72');
  // recover form state
  const [activeAbandonment, setActiveAbandonment] = useState<string | null>(null);
  const [recoveredOrderId, setRecoveredOrderId] = useState('');
  const [busy, setBusy] = useState(false);

  const canRead = session.permissions.includes('crm.buyers.read');
  const canAnalytics = session.permissions.includes('crm.analytics.read');
  const canSweep = session.permissions.includes('crm.admin.manage');

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [abandonmentList, metricsResult, eligibilityResult] = await Promise.allSettled([
        crmApi.listAbandonments(undefined, 30),
        canAnalytics ? crmApi.recoveryMetrics() : Promise.resolve(null),
        crmApi.recoveryEligibility(undefined, Number(windowHours)),
      ]);
      if (abandonmentList.status === 'fulfilled') setAbandonments(abandonmentList.value.items);
      if (metricsResult.status === 'fulfilled' && metricsResult.value) setMetrics(metricsResult.value as RecoveryMetrics);
      if (eligibilityResult.status === 'fulfilled') setEligibility(eligibilityResult.value as RecoveryEligibility);
    } catch (reason) { setError(reason); }
    finally { setLoading(false); }
  }, [canAnalytics, windowHours]);

  useEffect(() => { void load(); }, [load]);

  async function sweep() {
    if (!window.confirm('Registrar os abandonos pendentes desta janela?')) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await crmApi.sweepAbandonments();
      setNotice(`Varredura: ${result.recorded} registrado(s), ${result.skipped} já existente(s).`);
      await load();
    } catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }

  async function recover(event: FormEvent) {
    event.preventDefault();
    if (!activeAbandonment) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const target = abandonments.find((a) => a.id === activeAbandonment);
      if (!target) return;
      await crmApi.recoverAbandonment(target.id, target.orderId, recoveredOrderId.trim());
      setNotice(`Abandono ${target.id.slice(0, 8)} marcado como recuperado.`);
      setActiveAbandonment(null); setRecoveredOrderId('');
      await load();
    } catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }

  if (!canRead) {
    return <Section id="crm-recovery" title="Recuperação de vendas" subtitle="Abandonos de checkout e recuperação"><Empty what="Sem permissão de leitura de abandonos." /></Section>;
  }

  return (
    <Section id="crm-recovery" title="Recuperação de vendas" subtitle="Abandonos e recuperação de pedidos de checkout" actions={<>
      {canSweep && <button className="secondary" type="button" onClick={() => void sweep()} disabled={busy}>Varredura agora</button>}
      <button className="secondary" type="button" onClick={() => void load()}>Atualizar</button>
    </>}>
      <ErrorBox error={error} />
      {notice && <Notice>{notice}</Notice>}
      {loading && <Loading />}
      {!loading && (
        <>
          {metrics && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 10, marginBottom: 12 }}>
            <div className="card" style={{ margin: 0, padding: 12 }}><p className="muted" style={{ margin: 0, fontSize: '.72rem', textTransform: 'uppercase' }}>Abandonos</p><p style={{ margin: '4px 0 0', fontSize: '1.3rem', fontWeight: 800 }}>{metrics.abandoned}</p></div>
            <div className="card" style={{ margin: 0, padding: 12 }}><p className="muted" style={{ margin: 0, fontSize: '.72rem', textTransform: 'uppercase' }}>Recuperados</p><p style={{ margin: '4px 0 0', fontSize: '1.3rem', fontWeight: 800 }}>{metrics.recovered}</p></div>
            <div className="card" style={{ margin: 0, padding: 12 }}><p className="muted" style={{ margin: 0, fontSize: '.72rem', textTransform: 'uppercase' }}>Taxa</p><p style={{ margin: '4px 0 0', fontSize: '1.3rem', fontWeight: 800 }}>{metrics.recoveryRate.toFixed(2)}%</p></div>
            <div className="card" style={{ margin: 0, padding: 12 }}><p className="muted" style={{ margin: 0, fontSize: '.72rem', textTransform: 'uppercase' }}>Receita recuperada</p><p style={{ margin: '4px 0 0', fontSize: '1.3rem', fontWeight: 800 }}>{money(metrics.recoveredRevenueCents)}</p></div>
          </div>}

          {canAnalytics && <p className="muted" style={{ marginBottom: 8 }}>Elegível para recuperação (janela de {eligibility?.windowHours ?? Number(windowHours)}h)</p>}
          {eligibility && eligibility.items.length > 0 && canAnalytics && <div className="table-wrap"><table className="table" style={{ width: '100%', marginBottom: 12 }}>
            <thead><tr><th>E-mail</th><th>Nome</th><th>Evento</th><th>Abandonado</th><th>Expira</th></tr></thead>
            <tbody>{eligibility.items.slice(0, 10).map((item) => <tr key={item.abandonmentId}>
              <td>{item.email}</td><td>{item.fullName}</td><td>{item.eventId.slice(0, 8)}</td><td>{dateTime(item.abandonedAt)}</td><td>{dateTime(item.expiresAt)}</td>
            </tr>)}</tbody>
          </table></div>}

          <label style={{ display: 'block', margin: '4px 0 8px' }}>Janela de elegibilidade (horas)<input type="number" min={1} max={720} value={windowHours} onChange={(e) => setWindowHours(e.target.value)} /></label>

          {abandonments.length === 0 ? <Empty what="Nenhum abandono registrado." /> : <div className="table-wrap"><table className="table" style={{ width: '100%' }}>
            <thead><tr><th>Abandono</th><th>Evento</th><th>Order</th><th>Abandonado</th><th>Status</th><th></th></tr></thead>
            <tbody>{abandonments.map((item) => <tr key={item.id}>
              <td><small>{item.id.slice(0, 8)}</small></td><td><small>{item.eventId.slice(0, 8)}</small></td><td><small>{item.orderId.slice(0, 8)}</small></td><td>{dateTime(item.abandonedAt)}</td>
              <td><BadgeTone value={item.recoveredAt ? 'recovered' : 'pending'} /></td>
              <td>{!item.recoveredAt && <button type="button" className="secondary" onClick={() => { setActiveAbandonment(activeAbandonment === item.id ? null : item.id); setRecoveredOrderId(''); }}>Marcar recuperado</button>}</td>
            </tr>)}</tbody>
          </table></div>}

          {activeAbandonment && <form className="card" onSubmit={recover} style={{ margin: '10px 0 0', padding: 12 }}>
            <p className="muted" style={{ margin: '0 0 6px' }}>Marcar abandono como recuperado. Informe o ID do pedido recuperado (deve pertencer ao mesmo comprador e estar PAID).</p>
            <label>ID do pedido recuperado (UUID)<input value={recoveredOrderId} onChange={(e) => setRecoveredOrderId(e.target.value)} required placeholder="UUID" /></label>
            <div className="actions" style={{ marginTop: 6 }}>
              <button disabled={busy || !recoveredOrderId.trim()} type="submit">{busy ? 'Salvando…' : 'Confirmar recuperação'}</button>
              <button type="button" className="secondary" onClick={() => { setActiveAbandonment(null); setRecoveredOrderId(''); }}>Cancelar</button>
            </div>
          </form>}
        </>
      )}
    </Section>
  );
}
