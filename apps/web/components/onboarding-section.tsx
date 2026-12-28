'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError } from '../lib/api';
import { getOnboardingDetail, requestCorrection } from '../lib/onboarding';
import { listKycCases } from '../lib/kyc';
import type { CorrectionRequestPresentation, KycCasePresentation } from '@jp2/contracts';

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return `${error.problem.detail} [${error.problem.code}]`;
  return error instanceof Error ? error.message : 'Erro inesperado';
}

const ONS_LABEL: Record<string, string> = {
  INCOMPLETE: 'Incompleto', PENDING_VALIDATION: 'Pendente de validação', UNDER_REVIEW: 'Em revisão',
  APPROVED: 'Aprovado', REJECTED: 'Rejeitado', REQUIRES_ACTION: 'Requer ação',
};
const KYC_LABEL: Record<string, string> = {
  PENDING: 'Pendente', UNDER_REVIEW: 'Em revisão', PASSED: 'Aprovado', FAILED: 'Rejeitado',
  REQUIRES_ACTION: 'Requer ação', MANUAL_REVIEW: 'Revisão manual',
};
const CORR_LABEL: Record<string, string> = {
  REQUESTED: 'Solicitada', IN_REVIEW: 'Em revisão', APPLIED: 'Aplicada', REJECTED: 'Rejeitada', CANCELLED: 'Cancelada',
};

interface OrganizerRef {
  id: string;
  legalName: string;
  tradeName: string | null;
}

export function OnboardingSection({ session, organizers }: { session: SessionResponse; organizers: OrganizerRef[] }) {
  const canRead = session.permissions.includes('organizers.onboarding.read');
  const canCorrect = session.permissions.includes('organizers.onboarding.correct');
  const [selectedOrganizerId, setSelectedOrganizerId] = useState<string | null>(organizers[0]?.id ?? null);
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof getOnboardingDetail>> | null>(null);
  const [kyc, setKyc] = useState<KycCasePresentation | null>(null);
  const [corrections, setCorrections] = useState<CorrectionRequestPresentation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const keys = useRef(new Map<string, string>());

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
      const detailResult = await getOnboardingDetail(selectedOrganizerId);
      setDetail(detailResult);
      setCorrections(detailResult.corrections ?? []);
      try {
        const kycResult = await listKycCases(selectedOrganizerId);
        setKyc(kycResult.latest as KycCasePresentation | null);
      } catch {
        setKyc(null);
      }
    } catch (reason_err) {
      setError(errorMessage(reason_err));
    } finally {
      setLoading(false);
    }
  }, [selectedOrganizerId]);

  useEffect(() => { void load(); }, [load]);

  if (!canRead) return null;

  async function submitCorrection(event: FormEvent) {
    event.preventDefault();
    if (!selectedOrganizerId) return;
    setError(null); setNotice(null);
    setBusy(true);
    try {
      await requestCorrection(selectedOrganizerId, { reason: reason.trim() }, keyFor(`correction:${selectedOrganizerId}:${reason.trim()}`));
      setNotice('Correção cadastral solicitada — a equipe interna irá revisar.');
      setReason('');
      await load();
    } catch (reason_err) { setError(errorMessage(reason_err)); }
    finally { setBusy(false); }
  }

  return (
    <section className="mp-admin-section" aria-labelledby="onboarding-section-title">
      <div className="section-heading">
        <h2 id="onboarding-section-title">Habilitação financeira</h2>
        {organizers.length > 1 && (
          <select aria-label="Organizador" value={selectedOrganizerId ?? ''} onChange={(e) => setSelectedOrganizerId(e.target.value || null)}>
            {organizers.map((item) => <option key={item.id} value={item.id}>{item.tradeName ?? item.legalName}</option>)}
          </select>
        )}
      </div>
      {error && <p className="mp-alert" role="alert">{error}</p>}
      {notice && <p className="mp-notice" role="status">{notice}</p>}
      {loading ? <p className="muted">Carregando habilitação…</p> : detail ? (
        <>
          <dl className="facts">
            <div><dt>Cadastro</dt><dd>{ONS_LABEL[detail.onboardingStatus] ?? detail.onboardingStatus}</dd></div>
            <div><dt>Tipo</dt><dd>{detail.registrationType === 'PF' ? 'Pessoa Física (PF)' : 'Pessoa Jurídica (PJ)'}</dd></div>
            <div><dt>KYC</dt><dd>{kyc ? (KYC_LABEL[kyc.status] ?? kyc.status) : 'Sem caso iniciado'}</dd></div>
            <div><dt>Versão</dt><dd>{detail.version}</dd></div>
          </dl>

          {detail.onboardingStatus === 'APPROVED' ? (
            <p className="mp-notice">Habilitado para repasse. Crie a conta de recebimento abaixo para habilitá-la.</p>
          ) : detail.onboardingStatus === 'REQUIRES_ACTION' ? (
            <p className="mp-alert" role="alert">Requer ação da equipe — acompanhe as correções abaixo. Repasses estão bloqueados.</p>
          ) : (
            <p className="muted">A habilitação está em andamento — repasses estão bloqueados até a aprovação do cadastro.</p>
          )}

          {kyc && kyc.status === 'REQUIRES_ACTION' && <p className="mp-alert" role="alert">Validação KYC requer ação adicional da equipe.</p>}
          {kyc && kyc.status === 'MANUAL_REVIEW' && <p className="muted">Caso KYC em revisão manual.</p>}

          {canCorrect && (
            <form onSubmit={submitCorrection} className="mp-form-grid">
              <h3 className="muted">Solicitar correção cadastral</h3>
              <label>Motivo<input value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={2000} /></label>
              <button disabled={busy || !reason.trim()} type="submit">Solicitar correção</button>
            </form>
          )}

          {corrections.length > 0 && (
            <ul className="audit-list">
              {corrections.map((corr) => (
                <li key={corr.id}>
                  <strong><span className="badge">{CORR_LABEL[corr.status] ?? corr.status}</span> {corr.reason}</strong>
                  {corr.reviewNotes && <small> · nota: {corr.reviewNotes}</small>}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : <p className="muted">Habilitação indisponível.</p>}
    </section>
  );
}
