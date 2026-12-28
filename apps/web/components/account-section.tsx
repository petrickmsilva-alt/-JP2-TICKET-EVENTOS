'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError } from '../lib/api';
import {
  createAccount, listAccounts, updateAccount,
  type PayoutAccountPresentation,
} from '../lib/finance';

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
  PENDING_VALIDATION: 'Aguardando validação',
  VALIDATED: 'Validada',
  REJECTED: 'Rejeitada',
  SUSPENDED: 'Suspensa',
};

function AccountForm({
  account,
  organizerId,
  disabled,
  busy,
  onSubmit,
}: {
  account: PayoutAccountPresentation | null;
  organizerId: string;
  disabled: boolean;
  busy: boolean;
  onSubmit: (payload: Record<string, unknown>) => void;
}) {
  const [beneficiaryName, setBeneficiaryName] = useState(account?.beneficiaryName ?? '');
  const [documentType, setDocumentType] = useState<'CPF' | 'CNPJ'>(account?.documentType ?? 'CPF');
  const [document, setDocument] = useState('');
  const [bankType, setBankType] = useState<'pix' | 'bank'>(account?.bankType ?? 'pix');
  const [pixKey, setPixKey] = useState('');
  const [bankCode, setBankCode] = useState(account?.bankCode ?? '');
  const [bankBranch, setBankBranch] = useState('');
  const [bankAccountNumber, setBankAccountNumber] = useState('');
  const [bankAccountType, setBankAccountType] = useState<'CHECKING' | 'SAVINGS'>('CHECKING');

  function submit(event: FormEvent) {
    event.preventDefault();
    const payload: Record<string, unknown> = {
      organizerId,
      beneficiaryName: beneficiaryName.trim(),
      documentType,
      bankType,
    };
    if (document.trim()) payload.document = document.trim();
    if (bankType === 'pix') {
      if (pixKey.trim()) payload.pixKey = pixKey.trim();
    } else {
      if (bankCode.trim()) payload.bankCode = bankCode.trim();
      if (bankBranch.trim()) payload.bankBranch = bankBranch.trim();
      if (bankAccountNumber.trim()) payload.bankAccountNumber = bankAccountNumber.trim();
      payload.bankAccountType = bankAccountType;
    }
    if (account) payload.version = account.version;
    onSubmit(payload);
  }

  return (
    <form onSubmit={submit} className="mp-form-grid">
      <label>Titular<input value={beneficiaryName} onChange={(e) => setBeneficiaryName(e.target.value)} required minLength={2} maxLength={200} /></label>
      <label>Tipo de documento
        <select value={documentType} onChange={(e) => setDocumentType(e.target.value as 'CPF' | 'CNPJ')}>
          <option value="CPF">CPF</option>
          <option value="CNPJ">CNPJ</option>
        </select>
      </label>
      <label>Documento numérico {account ? `(mantém ${account.documentLast4 ?? ''} — preencha para alterar)` : ''}<input value={document} onChange={(e) => setDocument(e.target.value)} inputMode="numeric" pattern="[0-9]{10,20}" maxLength={20} placeholder={account ? '••••' : '00000000000'} required={!account} /></label>
      <label>Tipo de conta
        <select value={bankType} onChange={(e) => setBankType(e.target.value as 'pix' | 'bank')}>
          <option value="pix">Pix</option>
          <option value="bank">Conta bancária</option>
        </select>
      </label>
      {bankType === 'pix' ? (
        <label>Chave Pix {account ? `(mantém ${account.pixKeyLast4 ?? ''} — preencha para alterar)` : ''}<input value={pixKey} onChange={(e) => setPixKey(e.target.value)} placeholder={account ? '••••' : 'chave@email.com'} required={!account} /></label>
      ) : (
        <>
          <label>Código do banco<input value={bankCode} onChange={(e) => setBankCode(e.target.value)} maxLength={8} placeholder="000" required={!account} /></label>
          <label>Agência<input value={bankBranch} onChange={(e) => setBankBranch(e.target.value)} maxLength={20} placeholder="00" /></label>
          <label>Número da conta {account ? `(mantém ${account.bankAccountLast4 ?? ''} — preencha para alterar)` : ''}<input value={bankAccountNumber} onChange={(e) => setBankAccountNumber(e.target.value)} inputMode="numeric" maxLength={30} placeholder={account ? '••••' : '00000-0'} required={!account} /></label>
          <label>Tipo
            <select value={bankAccountType} onChange={(e) => setBankAccountType(e.target.value as 'CHECKING' | 'SAVINGS')}>
              <option value="CHECKING">Corrente</option>
              <option value="SAVINGS">Poupança</option>
            </select>
          </label>
        </>
      )}
      <button disabled={disabled || busy} type="submit">{account ? 'Atualizar conta' : 'Cadastrar conta de recebimento'}</button>
    </form>
  );
}

export function AccountSection({
  session,
  organizers,
}: {
  session: SessionResponse;
  organizers: OrganizerRef[];
}) {
  const canManage = session.permissions.includes('finance.accounts.self.manage');
  const canRead = session.permissions.includes('finance.accounts.read');
  const [selectedOrganizerId, setSelectedOrganizerId] = useState<string | null>(organizers[0]?.id ?? null);
  const [accounts, setAccounts] = useState<PayoutAccountPresentation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const keys = useRef(new Map<string, string>());
  const selected = useMemo(() => accounts.find((item) => item.organizerId === selectedOrganizerId) ?? null, [accounts, selectedOrganizerId]);

  const keyFor = (fingerprint: string) => {
    let key = keys.current.get(fingerprint);
    if (!key) { key = crypto.randomUUID(); keys.current.set(fingerprint, key); }
    return key;
  };

  const load = useCallback(async () => {
    if (!selectedOrganizerId) return;
    setLoading(true);
    setError(null);
    try {
      const result = await listAccounts(selectedOrganizerId);
      setAccounts(result.items);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, [selectedOrganizerId]);

  useEffect(() => { void load(); }, [load]);

  if (!canRead) return null;

  async function submit(payload: Record<string, unknown>) {
    setError(null); setNotice(null);
    setBusy(true);
    try {
      const fingerprint = JSON.stringify(payload);
      const account = selected
        ? await updateAccount(selected.id, payload, keyFor(`account-update:${selected.id}:${selected.version}:${fingerprint}`))
        : await createAccount(payload, keyFor(`account-create:${selectedOrganizerId}:${fingerprint}`));
      setNotice(`Conta de recebimento ${STATUS_LABEL[account.validationStatus] ?? account.validationStatus} (v${account.version}).`);
      await load();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mp-admin-section" aria-labelledby="account-title">
      <div className="section-heading">
        <h2 id="account-title">Conta de recebimento</h2>
        {organizers.length > 1 && (
          <select aria-label="Organizador" value={selectedOrganizerId ?? ''} onChange={(e) => setSelectedOrganizerId(e.target.value || null)}>
            {organizers.map((item) => <option key={item.id} value={item.id}>{item.tradeName ?? item.legalName}</option>)}
          </select>
        )}
      </div>
      {error && <p className="mp-alert" role="alert">{error}</p>}
      {notice && <p className="mp-notice" role="status">{notice}</p>}
      {loading ? <p className="muted">Carregando conta…</p> : selected ? (
        <div className="facts">
          <div><dt>Titular</dt><dd>{selected.beneficiaryName}</dd></div>
          <div><dt>Documento</dt><dd>{selected.documentType} •••• {selected.documentLast4}</dd></div>
          <div><dt>Tipo</dt><dd>{selected.bankType === 'pix' ? 'Pix' : 'Conta bancária'}</dd></div>
          <div><dt>Detalhes</dt><dd>{selected.bankType === 'pix' ? `Chave: •••• ${selected.pixKeyLast4 ?? ''}` : `${selected.bankCode ?? ''} · conta •••• ${selected.bankAccountLast4 ?? ''}`}</dd></div>
          <div><dt>Status de validação</dt><dd>{STATUS_LABEL[selected.validationStatus] ?? selected.validationStatus}</dd></div>
          <div><dt>Repasses habilitados</dt><dd>{selected.payoutEnabled ? 'Habilitados' : 'Desabilitados'}</dd></div>
          <div><dt>Versão</dt><dd>{selected.version}</dd></div>
        </div>
      ) : (
        <p className="muted">Nenhuma conta de recebimento cadastrada. Cadastre a seguir para habilitar os repasses.</p>
      )}
      {canManage && selectedOrganizerId && (
        <AccountForm
          account={selected}
          organizerId={selectedOrganizerId}
          disabled={loading}
          busy={busy}
          onSubmit={(payload) => void submit(payload)}
        />
      )}
      {!canManage && (
        <p className="muted">Cadastro e validação de conta são gerenciados pela equipe interna. A validação é exigida antes de qualquer repasse.</p>
      )}
    </section>
  );
}
