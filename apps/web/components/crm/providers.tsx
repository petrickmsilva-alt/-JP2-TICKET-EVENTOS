'use client';

import { useCallback, useEffect, useState } from 'react';
import { crmApi, type ProviderStatus } from '../../lib/crm';
import { Section, ErrorBox, Loading, Empty, BadgeTone } from './shared';

export function CrmProviders({ session }: { session: { permissions: string[] } }) {
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [connectivity, setConnectivity] = useState<{ providerCode: string; ready: boolean; errorCode: string; note: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const canManage = session.permissions.includes('crm.admin.manage');

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setProviders((await crmApi.listProviders()).providers); }
    catch (reason) { setError(reason); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { if (canManage) void load(); else setLoading(false); }, [load, canManage]);

  async function checkNow() {
    setBusy(true); setError(null);
    try { setConnectivity(await crmApi.checkProviders()); }
    catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }

  if (!canManage) {
    return <Section id="crm-providers" title="Provedores" subtitle="Configuração do provedor de e-mail"><Empty what="Sem permissão de administração de provedores." /></Section>;
  }

  return (
    <Section id="crm-providers" title="Provedores de e-mail" subtitle="Configuração de provedor externo (sem chave persistida no navegador)" actions={<button className="secondary" type="button" disabled={busy} onClick={() => void checkNow()}>{busy ? 'Verificando…' : 'Verificar conectividade'}</button>}>
      <ErrorBox error={error} />
      {loading && <Loading />}
      {!loading && providers.map((provider) => (
        <div key={provider.providerCode} className="card" style={{ margin: '8px 0', padding: 14 }}>
          <div className="section-heading">
            <div><h3 style={{ margin: 0 }}>{provider.providerCode}</h3><p className="muted" style={{ margin: '2px 0 0' }}>{provider.note}</p></div>
            <BadgeTone value={provider.ready ? 'ready' : 'not configured'} />
          </div>
          <ul style={{ paddingLeft: 18, margin: '8px 0 0', color: 'var(--muted)' }}>
            <li>API key: {provider.credentialsPresent.apiKey ? 'configurada' : 'ausente'}</li>
            <li>Webhook secret: {provider.credentialsPresent.webhookSecret ? 'configurado' : 'ausente'}</li>
            <li>Base URL: {provider.credentialsPresent.apiBaseUrl ? 'configurada' : 'ausente'}</li>
            <li>Remetente: {provider.credentialsPresent.fromEmail ? 'configurado' : 'ausente'}</li>
          </ul>
        </div>
      ))}
      {connectivity && <div className="notice" role="status">
        <strong>{connectivity.providerCode}</strong> — {connectivity.ready ? 'conectado' : 'indisponível'} · {connectivity.errorCode} · {connectivity.note}
      </div>}
    </Section>
  );
}
