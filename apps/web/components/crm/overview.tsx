'use client';

import { useCallback, useEffect, useState } from 'react';
import { crmApi, type Overview } from '../../lib/crm';
import { Section, ErrorBox, Loading, Empty, money } from './shared';

export function CrmOverview({ organizerId, canReadInternalReports }: { organizerId?: string; canReadInternalReports: boolean }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [reports, setReports] = useState<Array<Record<string, unknown>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const result = await crmApi.overview(30, organizerId);
      setOverview(result);
      if (canReadInternalReports) {
        const orgReports = await crmApi.reportsByOrganizer().catch(() => null);
        setReports(orgReports?.items ?? []);
      }
    } catch (reason) { setError(reason); }
    finally { setLoading(false); }
  }, [organizerId, canReadInternalReports]);

  useEffect(() => { void load(); }, [load]);

  if (loading) return <Section id="crm-overview" title="Visão geral" subtitle="Indicadores comerciais do CRM"><Loading /></Section>;

  const kpis = overview ? [
    { label: 'Visitantes (30d)', value: String(overview.visitors) },
    { label: 'Leads com consentimento', value: String(overview.leadsConsented) },
    { label: 'Compradores', value: String(overview.buyers) },
    { label: 'Recompradores', value: String(overview.repeatBuyers) },
    { label: 'Taxa de conversão', value: `${overview.conversionRate.toFixed(2)}%` },
    { label: 'Receita paga', value: money(overview.revenueCents) },
    { label: 'Receita atribuída', value: money(overview.attributedRevenueCents) },
    { label: 'Receita recuperada', value: money(overview.recoveredRevenueCents) },
  ] : [];

  return (
    <Section id="crm-overview" title="Visão geral do CRM" subtitle={overview ? `Escopo: ${overview.scope} · janela de ${overview.windowDays} dias · ${overview.basis}` : undefined} actions={<button className="secondary" type="button" onClick={() => void load()}>Atualizar</button>}>
      <ErrorBox error={error} />
      {!overview ? <Empty what="Sem dados de visão geral." /> : (
        <>
          <div className="overview-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 10, margin: '8px 0 16px' }}>
            {kpis.map((kpi) => (
              <div key={kpi.label} className="card" style={{ margin: 0, padding: 14 }}>
                <p className="muted" style={{ margin: 0, fontSize: '.75rem', letterSpacing: '.06em', textTransform: 'uppercase' }}>{kpi.label}</p>
                <p style={{ margin: '6px 0 0', fontSize: '1.4rem', fontWeight: 800 }}>{kpi.value}</p>
              </div>
            ))}
          </div>
          <table className="table-wrap" style={{ width: '100%' }}>
            <thead><tr><th>Eventos</th><th>Visitantes</th><th>Compradores</th></tr></thead>
            <tbody><tr><td colSpan={3} className="muted">Visitantes por tipo: {Object.entries(overview.visitsByKind).map(([k, v]) => `${k} (${v})`).join(' · ') || '—'}</td></tr></tbody>
          </table>
          {reports && reports.length > 0 && <div style={{ marginTop: 16 }}>
            <h3 style={{ margin: '0 0 6px', fontSize: '.95rem' }}>Relatórios por organizador</h3>
            <div className="table-wrap"><table className="table" style={{ width: '100%' }}>
              <thead><tr><th>Organizador</th><th>Visitantes</th><th>Compradores</th><th>Pedidos pagos</th><th>Receita</th></tr></thead>
              <tbody>{reports.map((r) => (
                <tr key={String(r.organizerId)}><td>{String(r.name ?? r.organizerId)}</td><td>{String(r.visits ?? 0)}</td><td>{String(r.buyers ?? 0)}</td><td>{String(r.paidOrders ?? 0)}</td><td>{money(Number(r.revenueCents ?? 0))}</td></tr>
              ))}</tbody>
            </table></div>
          </div>}
        </>
      )}
    </Section>
  );
}
