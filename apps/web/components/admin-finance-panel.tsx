'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError } from '../lib/api';
import { money } from '../lib/commerce';
import {
  approvePayout, createProviderConfig, getReconciliationReport, listAccounts,
  listProviderConfigs, listPayouts, markPaidPayout, processPayout, updateProviderConfig,
  validateAccount, verifyProviderConfig,
  type PayoutAccountPresentation, type ProviderConfigPresentation, type ReconciliationReport,
} from '../lib/finance';
import type { PayoutPresentation } from '@jp2/contracts';

interface OrganizerRef {
  id: string;
  legalName: string;
  tradeName: string | null;
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return `${error.problem.detail} [${error.problem.code}]`;
  return error instanceof Error ? error.message : 'Erro inesperado';
}

const STATUS_LABEL: Record<string, string> = {
  REQUESTED: 'Solicitado', APPROVED: 'Aprovado', PROCESSING: 'Processando', PAID: 'Pago',
  REJECTED: 'Rejeitado', CANCELLED: 'Cancelado', FAILED: 'Falhou', REQUIRES_ACTION: 'Requer ação',
};

export function AdminFinancePanel({
  session,
  organizers,
}: {
  session: SessionResponse;
  organizers: OrganizerRef[];
}) {
  const canManageProvider = session.permissions.includes('finance.provider.manage');
  const canManageAccounts = session.permissions.includes('finance.accounts.manage');
  const canManagePayouts = session.permissions.includes('finance.payouts.manage');
  if (!canManageProvider && !canManageAccounts && !canManagePayouts) return null;

  return (
    <div className="admin-finance">
      {canManageProvider && <ProviderSection />}
      {canManageAccounts && <AccountSection session={session} organizers={organizers} />}
      {canManagePayouts && <PayoutQueue session={session} organizers={organizers} />}
      {canManagePayouts && <Reconciliation organizers={organizers} />}
    </div>
  );
}

const orgName = (organizers: OrganizerRef[], id: string) => {
  const item = organizers.find((o) => o.id === id);
  return item ? (item.tradeName ?? item.legalName) : `organizador ${id.slice(0, 8)}`;
};

function keyFor(keys: Map<string, string>, fingerprint: string): string {
  let key = keys.get(fingerprint);
  if (!key) { key = crypto.randomUUID(); keys.set(fingerprint, key); }
  return key;
}

/* ---------------- Provedor PSP ---------------- */

function ProviderSection() {
  const [configs, setConfigs] = useState<ProviderConfigPresentation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [providerCode, setProviderCode] = useState('');
  const [environment, setEnvironment] = useState<'test' | 'live'>('test');
  const [externalAccountId, setExternalAccountId] = useState('');
  const [maxAmount, setMaxAmount] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [rotateConfigId, setRotateConfigId] = useState<string | null>(null);
  const [rotationApiKey, setRotationApiKey] = useState('');
  const [rotationApiSecret, setRotationApiSecret] = useState('');
  const [rotationWebhookSecret, setRotationWebhookSecret] = useState('');
  const keys = useRef(new Map<string, string>());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await listProviderConfigs();
      setConfigs(result.items);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setError(null); setNotice(null); setBusy('new');
    try {
      const payload: Record<string, unknown> = {
        providerCode: providerCode.trim(), environment, enabled: false,
        ...(externalAccountId.trim() ? { externalAccountId: externalAccountId.trim() } : {}),
        ...(maxAmount && Number(maxAmount) > 0 ? { transferParams: { maxTransferAmountCents: Number(maxAmount) } } : {}),
        // Secrets are passed only at creation/rotation — never persisted client-side.
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(apiSecret.trim() ? { apiSecret: apiSecret.trim() } : {}),
        ...(webhookSecret.trim() ? { webhookSecret: webhookSecret.trim() } : {}),
      };
      await createProviderConfig(payload, keyFor(keys.current, `provider-create:${JSON.stringify(payload)}`));
      setProviderCode(''); setExternalAccountId(''); setMaxAmount('');
      setApiKey(''); setApiSecret(''); setWebhookSecret('');
      setNotice('Configuração do provedor criada — credenciais cifradas no servidor.');
      await load();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  async function rotate(config: ProviderConfigPresentation, input: Record<string, unknown>) {
    setError(null); setNotice(null); setBusy(`rotate-${config.id}`);
    try {
      await updateProviderConfig(config.id, { ...input, version: config.version }, keyFor(keys.current, `provider-rotate:${config.id}:${config.version}`));
      setRotationApiKey(''); setRotationApiSecret(''); setRotationWebhookSecret('');
      setNotice(`Credenciais de ${config.providerCode} atualizadas (rotação). Nenhuma credencial é reexibida.`);
      await load();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  async function verify(config: ProviderConfigPresentation) {
    setError(null); setBusy(`verify-${config.id}`);
    try {
      await verifyProviderConfig(config.id);
      setNotice(`Provedor ${config.providerCode} (${config.environment}) verificado.`);
      await load();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  async function toggleEnabled(config: ProviderConfigPresentation, enabled: boolean) {
    setError(null); setBusy(`enable-${config.id}`);
    try {
      await updateProviderConfig(config.id, { enabled, version: config.version }, keyFor(keys.current, `provider-enable:${config.id}:${config.version}`));
      setNotice(enabled ? `Provedor ${config.providerCode} (${config.environment}) habilitado.` : `Provedor ${config.providerCode} (${config.environment}) desabilitado.`);
      await load();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  return (
    <section className="mp-admin-section" aria-labelledby="provider-title">
      <h2 id="provider-title">Provedor de pagamentos (PSP)</h2>
      <p className="muted">Cadastro de credenciais e ambiente de transferência. Nunca exiba nem registre credenciais — elas são cifradas no servidor. A habilitação LIVE é explícita.</p>
      {error && <p className="mp-alert" role="alert">{error}</p>}
      {notice && <p className="mp-notice" role="status">{notice}</p>}
      {loading ? <p className="muted">Carregando configurações…</p> : (
        <>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Provedor</th><th>Ambiente</th><th>Habilitar</th><th>Última verificação</th><th>Credenciais</th><th></th></tr></thead>
              <tbody>
                {configs.map((config) => (
                  <tr key={config.id}>
                    <td>{config.providerCode}</td>
                    <td>{config.environment === 'live' ? 'Produção (LIVE)' : 'Teste'}</td>
                    <td>{config.enabled ? <span className="badge active">Habilitado</span> : <span className="badge">Desabilitado</span>}</td>
                    <td>{config.lastVerifiedAt ? new Date(config.lastVerifiedAt).toLocaleString('pt-BR') : '—'}</td>
                    <td>
                      {config.apiSecretConfigured ? 'Segredo: ✓' : ''}{config.apiKeyLast4 ? ` chave: •••• ${config.apiKeyLast4}` : ''}{config.webhookSecretConfigured ? ' webhook: ✓' : ''}
                    </td>
                    <td>
                      <button type="button" className="secondary" disabled={busy === `verify-${config.id}`} onClick={() => void verify(config)}>Verificar</button>
                      {!config.enabled ? <button type="button" disabled={busy === `enable-${config.id}`} onClick={() => void toggleEnabled(config, true)}>Habilitar</button>
                        : <button type="button" className="secondary" disabled={busy === `enable-${config.id}`} onClick={() => void toggleEnabled(config, false)}>Desabilitar</button>}
                    </td>
                  </tr>
                ))}
                {configs.length === 0 && <tr><td colSpan={6} className="muted">Nenhuma configuração de PSP registrada.</td></tr>}
              </tbody>
            </table>
          </div>
          <form onSubmit={create} className="mp-form-grid">
            <h3 className="muted">Cadastrar novo provedor</h3>
            <label>Código<input value={providerCode} onChange={(e) => setProviderCode(e.target.value)} required maxLength={64} placeholder="ex.: test-simulator" /></label>
            <label>Ambiente
              <select value={environment} onChange={(e) => setEnvironment(e.target.value as 'test' | 'live')}>
                <option value="test">Teste (simulador)</option>
                <option value="live">Produção (LIVE)</option>
              </select>
            </label>
            <label>ID de conta externa<input value={externalAccountId} onChange={(e) => setExternalAccountId(e.target.value)} maxLength={200} placeholder="ID externo do PSP" /></label>
            <label>Limite de transferência (centavos)<input inputMode="numeric" value={maxAmount} onChange={(e) => setMaxAmount(e.target.value)} maxLength={11} /></label>
            <label>API Key (opcional — exibida somente nos últimos 4)<input value={apiKey} onChange={(e) => setApiKey(e.target.value)} maxLength={500} placeholder="••••••" autoComplete="off" /></label>
            <label>API Secret (opcional)<input type="password" value={apiSecret} onChange={(e) => setApiSecret(e.target.value)} maxLength={500} placeholder="••••••" autoComplete="off" /></label>
            <label>Webhook Secret (opcional)<input type="password" value={webhookSecret} onChange={(e) => setWebhookSecret(e.target.value)} maxLength={500} placeholder="••••••" autoComplete="off" /></label>
            <button disabled={busy === 'new'} type="submit">Cadastrar</button>
          </form>
          {configs.length > 0 && (
            <form onSubmit={(event) => {
              event.preventDefault();
              const config = configs.find((c) => c.id === rotateConfigId);
              if (!config) return;
              const input: Record<string, unknown> = {};
              if (rotationApiKey.trim()) input.apiKey = rotationApiKey.trim();
              if (rotationApiSecret.trim()) input.apiSecret = rotationApiSecret.trim();
              if (rotationWebhookSecret.trim()) input.webhookSecret = rotationWebhookSecret.trim();
              if (Object.keys(input).length === 0) { setError('Informe ao menos uma credencial para rotacionar.'); return; }
              void rotate(config, input);
            }} className="mp-form-grid">
              <h3 className="muted">Rotacionar credenciais</h3>
              <label>Provedor
                <select value={rotateConfigId ?? configs[0]?.id ?? ''} onChange={(e) => setRotateConfigId(e.target.value)}>
                  {configs.map((config) => <option key={config.id} value={config.id}>{config.providerCode} ({config.environment})</option>)}
                </select>
              </label>
              <label>Nova API Key<input value={rotationApiKey} onChange={(e) => setRotationApiKey(e.target.value)} maxLength={500} autoComplete="off" /></label>
              <label>Novo API Secret<input type="password" value={rotationApiSecret} onChange={(e) => setRotationApiSecret(e.target.value)} maxLength={500} autoComplete="off" /></label>
              <label>Novo Webhook Secret<input type="password" value={rotationWebhookSecret} onChange={(e) => setRotationWebhookSecret(e.target.value)} maxLength={500} autoComplete="off" /></label>
              <button disabled={busy !== null} type="submit">Rotacionar</button>
            </form>
          )}
        </>
      )}
    </section>
  );
}

/* ---------------- Contas de recebimento ---------------- */

function AccountSection({ session, organizers }: { session: SessionResponse; organizers: OrganizerRef[] }) {
  const canRead = session.permissions.includes('finance.accounts.read');
  const canManage = session.permissions.includes('finance.accounts.manage');
  const [accounts, setAccounts] = useState<PayoutAccountPresentation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setAccounts((await listAccounts()).items);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  const visible = canRead && canManage;

  useEffect(() => { if (visible) void load(); }, [load, visible]);

  async function setStatus(account: PayoutAccountPresentation, validationStatus: string, payoutEnabled?: boolean) {
    setError(null); setNotice(null); setBusy(account.id);
    try {
      const input: { validationStatus: string; payoutEnabled?: boolean; version: number } = { validationStatus, version: account.version };
      if (payoutEnabled !== undefined) input.payoutEnabled = payoutEnabled;
      await validateAccount(account.id, input,
        keyFor(keys.current, `account-validate:${account.id}:${account.version}:${validationStatus}:${String(payoutEnabled)}`));
      setNotice(`Conta de ${account.beneficiaryName} atualizada para ${validationStatus}.`);
      await load();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  if (!visible) return null;

  return (
    <section className="mp-admin-section" aria-labelledby="accounts-title">
      <h2 id="accounts-title">Contas de recebimento dos organizadores</h2>
      {error && <p className="mp-alert" role="alert">{error}</p>}
      {notice && <p className="mp-notice" role="status">{notice}</p>}
      {loading ? <p className="muted">Carregando contas…</p> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Titular</th><th>Organizador</th><th>Tipo</th><th>Documento</th><th>Status</th><th>Repasses</th><th></th></tr></thead>
            <tbody>
              {accounts.map((account) => (
                <tr key={account.id}>
                  <td>{account.beneficiaryName}</td>
                  <td>{orgName(organizers, account.organizerId)}</td>
                  <td>{account.bankType === 'pix' ? 'Pix' : 'Banco'}</td>
                  <td>{account.documentType} •••• {account.documentLast4 ?? ''}</td>
                  <td>{account.validationStatus}</td>
                  <td>{account.payoutEnabled ? 'Habilitados' : 'Desabilitados'}</td>
                  <td className="actions">
                    {!account.payoutEnabled && (account.validationStatus === 'VALIDATED' || account.validationStatus === 'PENDING_VALIDATION') && (
                      <button type="button" disabled={busy === account.id} onClick={() => void setStatus(account, 'VALIDATED', true)}>Habilitar</button>
                    )}
                    {account.validationStatus === 'REJECTED' && (
                      <button type="button" className="secondary" disabled={busy === account.id} onClick={() => void setStatus(account, 'PENDING_VALIDATION', false)}>Reabrir</button>
                    )}
                    {account.payoutEnabled && (
                      <button type="button" className="secondary" disabled={busy === account.id} onClick={() => void setStatus(account, account.validationStatus, false)}>Desabilitar</button>
                    )}
                    {!canManage && <span className="muted">Somente leitura</span>}
                  </td>
                </tr>
              ))}
              {accounts.length === 0 && <tr><td colSpan={7} className="muted">Nenhuma conta de recebimento cadastrada.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/* ---------------- Fila de repasses ---------------- */

function PayoutQueue({ session, organizers }: { session: SessionResponse; organizers: OrganizerRef[] }) {
  const canList = session.permissions.includes('finance.settlements.read');
  const canApprove = session.permissions.includes('finance.payouts.approve');
  const [payouts, setPayouts] = useState<PayoutPresentation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await listPayouts({ limit: 20 });
      setPayouts(result.items);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  const visible = canList;

  useEffect(() => { if (visible) void load(); }, [load, visible]);

  async function act(id: string, action: 'approve' | 'process' | 'paid', label: string) {
    // Fresh idempotency key per click is avoided — the service dedupes on key+payload.
    setError(null); setNotice(null); setBusy(id);
    try {
      const ops = { approve: approvePayout, process: processPayout, paid: markPaidPayout } as const;
      await ops[action](id, keyFor(keys.current, `payout-${action}:${id}`));
      setNotice(`Repasse ${label}.`);
      await load();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  const active = payouts.filter((p) => ['REQUESTED', 'APPROVED', 'PROCESSING', 'REQUIRES_ACTION'].includes(p.status));

  if (!visible) return null;

  return (
    <section className="mp-admin-section" aria-labelledby="queue-title">
      <h2 id="queue-title">Repasses em andamento / aguardando aprovação</h2>
      {error && <p className="mp-alert" role="alert">{error}</p>}
      {notice && <p className="mp-notice" role="status">{notice}</p>}
      {loading ? <p className="muted">Carregando fila…</p> : active.length === 0 ? (
        <p className="muted">Nenhum repasse em andamento.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Organizador</th><th>Valor</th><th>Status</th><th>Ref. PSP</th><th></th></tr></thead>
            <tbody>
              {active.map((payout) => (
                <tr key={payout.id}>
                  <td>{orgName(organizers, payout.organizerId)}</td>
                  <td>{money(payout.amountCents)}</td>
                  <td>{STATUS_LABEL[payout.status] ?? payout.status}</td>
                  <td><small>{payout.providerPayoutId ?? '—'}</small></td>
                  <td className="actions">
                    {canApprove && payout.status === 'REQUESTED' && <button type="button" disabled={busy === payout.id} onClick={() => void act(payout.id, 'approve', 'aprovado')}>Aprovar</button>}
                    {canApprove && payout.status === 'APPROVED' && <button type="button" disabled={busy === payout.id} onClick={() => void act(payout.id, 'process', 'processado')}>Processar</button>}
                    {canApprove && (payout.status === 'PROCESSING' || payout.status === 'REQUIRES_ACTION') && <button type="button" disabled={busy === payout.id} onClick={() => void act(payout.id, 'paid', 'marcado pago')}>Confirmar pago</button>}
                    {!canApprove && <span className="muted">Somente leitura</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/* ---------------- Conciliação ---------------- */

function Reconciliation({ organizers }: { organizers: OrganizerRef[] }) {
  const [report, setReport] = useState<ReconciliationReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    getReconciliationReport()
      .then((result) => { if (active) setReport(result); })
      .catch((reason) => { if (active) setError(errorMessage(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  return (
    <section className="mp-admin-section" aria-labelledby="recon-title">
      <h2 id="recon-title">Conciliação PSP</h2>
      {error && <p className="mp-alert" role="alert">{error}</p>}
      {loading ? <p className="muted">Carregando conciliação…</p> : report ? (
        <>
          <dl className="facts">
            <div><dt>Repasses rastreados</dt><dd>{report.summary.total}</dd></div>
            <div><dt>Divergentes</dt><dd>{report.summary.diverged}</dd></div>
            <div><dt>Status</dt><dd>{Object.entries(report.summary.byStatus).map(([k, v]) => `${k}: ${v}`).join(', ') || '—'}</dd></div>
          </dl>
          {report.items.filter((item) => item.divergent).length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Repasse</th><th>Organizador</th><th>Status</th><th>Ref. PSP</th><th>Detalhe</th></tr></thead>
                <tbody>
                  {report.items.filter((item) => item.divergent).map((item) => (
                    <tr key={item.payoutId}>
                      <td><small>{item.payoutId}</small></td>
                      <td>{orgName(organizers, item.organizerId)}</td>
                      <td>{item.status}</td>
                      <td><small>{item.providerPayoutId ?? '—'}</small></td>
                      <td>{item.detail ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : <p className="muted">Sem conciliação disponível.</p>}
    </section>
  );
}
