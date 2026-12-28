'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError } from '../lib/api';
import { listProviderConfigs, verifyProviderConfig, updateProviderConfig } from '../lib/finance';
import { listKycProviders, verifyKycProvider, activateKycProviderLive } from '../lib/kyc';

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return `${error.problem.detail} [${error.problem.code}]`;
  return error instanceof Error ? error.message : 'Erro inesperado';
}

interface PsiView {
  kind: 'PSP' | 'KYC';
  id: string;
  providerCode: string;
  environment: 'test' | 'live';
  enabled: boolean;
  lastVerifiedAt: string | null;
  webhookSecretConfigured: boolean;
  version: number;
}

export function LiveActivationPanel({ session }: { session: SessionResponse }) {
  const canManageProvider = session.permissions.includes('finance.provider.manage');
  const canManageKyc = session.permissions.includes('kyc.providers.manage');
  if (!canManageProvider && !canManageKyc) return null;

  return (
    <section className="mp-admin-section" aria-labelledby="live-activation-title">
      <h2 id="live-activation-title">Preparação LIVE — ativação explícita</h2>
      <p className="muted">
        A plataforma permanece em TEST até o Diretor concluir os cadastros finais e autorizar explicitamente a ativação.
        Nenhuma ativação LIVE acontece por configuração, toggle ou botão automático — sempre via ação explícita gravada na trilha de auditoria.
      </p>
      {canManageProvider && <LiveGroup label="PSP / pagamentos" buildView={buildPspView} verify={verifyPsp} activate={activatePsp} />}
      {canManageKyc && <LiveGroup label="KYC / validação" buildView={buildKycView} verify={verifyKyc} activate={activateKyc} />}
    </section>
  );
}

function LiveGroup({ label, buildView, verify, activate }: {
  label: string;
  buildView: () => Promise<PsiView[]>;
  verify: (item: PsiView) => Promise<void>;
  activate: (item: PsiView, reason: string) => Promise<void>;
}) {
  const [items, setItems] = useState<PsiView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await buildView());
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setLoading(false); }
  }, [buildView]);

  useEffect(() => { void load(); }, [load]);

  async function doVerify(item: PsiView) {
    setError(null); setNotice(null);
    setBusy(`verify:${item.id}`);
    try {
      await verify(item); setNotice(`${item.providerCode} (${item.environment}) verificado.`);
      await load();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  async function doActivate(event: FormEvent, item: PsiView) {
    event.preventDefault();
    setError(null); setNotice(null);
    if (reason.trim().length < 20) { setError('Justificativa deve ter pelo menos 20 caracteres.'); return; }
    setBusy(`activate:${item.id}`);
    try {
      await activate(item, reason.trim());
      setNotice(`${item.providerCode} (${item.environment}) ativado explicitamente.`);
      setReason('');
      await load();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  return (
    <div className="admin-finance">
      <h3 className="muted">{label}</h3>
      {error && <p className="mp-alert" role="alert">{error}</p>}
      {notice && <p className="mp-notice" role="status">{notice}</p>}
      {loading ? <p className="muted">Carregando…</p> : items.length === 0 ? (
        <p className="muted">Nenhum provedor registrado.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Provedor</th><th>Ambiente</th><th>Habilitado</th><th>Webhook</th><th>Verificado</th><th></th></tr></thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>{item.providerCode}</td>
                  <td>{item.environment === 'live' ? 'Produção (LIVE)' : 'Teste'}</td>
                  <td>{item.enabled ? <span className="badge active">Habilitado</span> : <span className="badge">Desabilitado</span>}</td>
                  <td>{item.webhookSecretConfigured ? '✓' : '—'}</td>
                  <td>{item.lastVerifiedAt ? new Date(item.lastVerifiedAt).toLocaleString('pt-BR') : '—'}</td>
                  <td className="actions">
                    {item.environment === 'test' && (
                      <button type="button" className="secondary" disabled={busy === `verify:${item.id}`} onClick={() => void doVerify(item)}>Verificar</button>
                    )}
                    {item.environment === 'live' && !item.enabled && (
                      <form onSubmit={(e) => void doActivate(e, item)} className="mp-form-grid">
                        <input aria-label="Justificativa" required minLength={20} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Justificativa (mín. 20 caracteres)" />
                        <button disabled={busy === `activate:${item.id}`} type="submit">Ativar LIVE explicitamente</button>
                      </form>
                    )}
                    {item.enabled && <button type="button" className="secondary" disabled={busy === `verify:${item.id}`} onClick={() => void doVerify(item)}>Revisar</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ---------- Adapters de view ---------- */

function buildPspView(): Promise<PsiView[]> {
  return listProviderConfigs().then(({ items }) => items.map((item) => ({
    kind: 'PSP' as const,
    id: item.id,
    providerCode: item.providerCode,
    environment: item.environment === 'live' ? 'live' : 'test',
    enabled: item.enabled,
    lastVerifiedAt: item.lastVerifiedAt,
    webhookSecretConfigured: item.webhookSecretConfigured,
    version: item.version,
  })));
}

function buildKycView(): Promise<PsiView[]> {
  return listKycProviders().then(({ items }) => items.map((item) => ({
    kind: 'KYC' as const,
    id: item.id,
    providerCode: item.providerCode,
    environment: item.environment === 'live' ? 'live' : 'test',
    enabled: item.enabled,
    lastVerifiedAt: item.lastVerifiedAt,
    webhookSecretConfigured: item.webhookSecretConfigured,
    version: item.version,
  })));
}

async function verifyPsp(item: PsiView) { await verifyProviderConfig(item.id); }
async function verifyKyc(item: PsiView) { await verifyKycProvider(item.id); }

async function activatePsp(item: PsiView, reason: string) {
  const key = crypto.randomUUID();
  await updateProviderConfig(item.id, { enabled: true, reason, version: item.version }, key);
}

async function activateKyc(item: PsiView, reason: string) {
  const key = crypto.randomUUID();
  await activateKycProviderLive(item.id, { reason, version: item.version }, key);
}
