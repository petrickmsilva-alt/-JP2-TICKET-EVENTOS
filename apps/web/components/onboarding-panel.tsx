'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { SessionResponse, OnboardingDetail, CorrectionRequestPresentation, OnboardingEventPresentation } from '@jp2/contracts';
import { ApiError } from '../lib/api';
import {
  getOnboardingDetail, getOnboardingHistory, listOnboardingQueue,
  onboardingAction, registerOrganizer, requestCorrection, reviewCorrection,
  type OnboardingQueueResponse,
} from '../lib/onboarding';
import { startKycCase, simulateKycOutcome, reviewKycCase } from '../lib/kyc';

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
  REQUIRES_ACTION: 'Requer ação', MANUAL_REVIEW: 'Revisão manual', NO_CASE: 'Sem caso',
};

export function OnboardingPanel({ session }: { session: SessionResponse }) {
  const canManage = session.permissions.includes('organizers.onboarding.manage');
  const canRead = session.permissions.includes('organizers.onboarding.read');
  const [data, setData] = useState<OnboardingQueueResponse | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<OnboardingDetail | null>(null);
  const [history, setHistory] = useState<OnboardingEventPresentation[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null); // action key like 'approve:<id>' or 'register:<id>'
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [blockReason, setBlockReason] = useState('');
  const [correctionReason, setCorrectionReason] = useState('');
  const [regForm, setRegForm] = useState({ registrationType: 'PJ', representativeName: '', representativeDocument: '', validationNotes: '' });
  const keys = useRef(new Map<string, string>());

  const keyFor = (fingerprint: string) => {
    let key = keys.current.get(fingerprint);
    if (!key) { key = crypto.randomUUID(); keys.current.set(fingerprint, key); }
    return key;
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await listOnboardingQueue({ status: statusFilter || undefined, limit: 50 });
      setData(result);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => { void load(); }, [load]);

  const select = useCallback(async (organizerId: string) => {
    setSelectedId(organizerId);
    setError(null);
    try {
      const detailResult = await getOnboardingDetail(organizerId);
      setDetail(detailResult);
      setRegForm({
        registrationType: detailResult.registrationType ?? 'PJ',
        representativeName: detailResult.representativeName ?? '',
        representativeDocument: '',
        validationNotes: detailResult.validationNotes ?? '',
      });
      const historyResult = await getOnboardingHistory(organizerId);
      setHistory(historyResult.items);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }, []);

  const selectedItem = useMemo(() => data?.items.find((item) => item.organizerId === selectedId) ?? null, [data, selectedId]);

  async function act(action: 'approve' | 'reject' | 'complement' | 'block' | 'unblock') {
    if (!selectedId || !detail) return;
    setError(null); setNotice(null);
    const busyKey = `${action}:${selectedId}`;
    setBusy(busyKey);
    try {
      const input: { note?: string; reason?: string; version: number } = { version: detail.version };
      if (action === 'block') {
        input.reason = blockReason.trim();
      } else if (note.trim()) {
        input.note = note.trim();
      }
      await onboardingAction(selectedId, action, input, keyFor(`${busyKey}:${input.note ?? input.reason ?? ''}`));
      setNotice(`Ação executada: ${action}.`);
      setNote(''); setBlockReason('');
      await load();
      await select(selectedId);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  async function submitRegistration(event: FormEvent) {
    event.preventDefault();
    if (!selectedId || !detail) return;
    setError(null); setNotice(null);
    setBusy(`register:${selectedId}`);
    try {
      await registerOrganizer(selectedId, {
        registrationType: regForm.registrationType as 'PF' | 'PJ',
        ...(regForm.representativeName.trim() ? { representativeName: regForm.representativeName.trim() } : {}),
        ...(regForm.representativeDocument.trim() ? { representativeDocument: regForm.representativeDocument.trim() } : {}),
        ...(regForm.validationNotes.trim() ? { validationNotes: regForm.validationNotes.trim() } : {}),
        version: detail.version,
      }, keyFor(`register:${selectedId}:${detail.version}`));
      setNotice('Cadastro atualizado — mudança cadastral força nova validação.');
      setRegForm((prev) => ({ ...prev, representativeDocument: '' }));
      await load();
      await select(selectedId);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  async function submitCorrection(event: FormEvent) {
    event.preventDefault();
    if (!selectedId) return;
    setError(null); setNotice(null);
    setBusy(`correction:${selectedId}`);
    try {
      await requestCorrection(selectedId, { reason: correctionReason.trim() }, keyFor(`correction:${selectedId}:${correctionReason.trim()}`));
      setNotice('Correção cadastral solicitada — cadastro em REQUIRES_ACTION.');
      setCorrectionReason('');
      await load();
      await select(selectedId);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  async function reviewCorrectionAction(correctionId: string, approve: boolean) {
    if (!selectedId || !detail) return;
    setError(null); setNotice(null);
    setBusy(`review:${correctionId}`);
    try {
      await reviewCorrection(selectedId, correctionId, { approve, version: detail.version }, keyFor(`review:${correctionId}:${detail.version}:${approve}`));
      setNotice(approve ? 'Correção aceita — volta para PENDING_VALIDATION.' : 'Correção rejeitada.');
      await load();
      await select(selectedId);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  async function startKyc() {
    if (!selectedId) return;
    setError(null); setNotice(null);
    setBusy(`kyc-start:${selectedId}`);
    try {
      await startKycCase(selectedId, keyFor(`kyc-start:${selectedId}`));
      setNotice('Caso KYC iniciado (TEST) — aguardando conclusão do provedor.');
      await load();
      await select(selectedId);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  async function simulateKyc(outcome: 'PASSED' | 'FAILED' | 'REQUIRES_ACTION') {
    if (!selectedId || !detail?.kyc) return;
    setError(null); setNotice(null);
    setBusy(`kyc-simulate:${detail.kyc.id}`);
    try {
      await simulateKycOutcome(selectedId, detail.kyc.id, { outcome });
      setNotice(`Resultado do KYC simulado: ${outcome} (apenas TEST).`);
      await load();
      await select(selectedId);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  async function reviewKycManual(decision: 'PASSED' | 'FAILED') {
    if (!selectedId || !detail?.kyc) return;
    setError(null); setNotice(null);
    setBusy(`kyc-review:${detail.kyc.id}`);
    try {
      await reviewKycCase(selectedId, detail.kyc.id, { decision, version: detail.kyc.version }, keyFor(`kyc-review:${detail.kyc.id}:${detail.kyc.version}:${decision}`));
      setNotice(`Revisão manual registrada: ${decision}.`);
      await load();
      await select(selectedId);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }

  if (!canRead) return null;

  return (
    <>
      <section className="mp-admin-section" aria-labelledby="onboarding-title">
        <div className="section-heading">
          <h2 id="onboarding-title">Habilitação de organizadores (cadastro e KYC)</h2>
          <select aria-label="Status cadastral" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setSelectedId(null); }}>
            <option value="">Todos os status</option>
            <option value="INCOMPLETE">Incompleto</option>
            <option value="PENDING_VALIDATION">Pendente de validação</option>
            <option value="UNDER_REVIEW">Em revisão</option>
            <option value="APPROVED">Aprovado</option>
            <option value="REJECTED">Rejeitado</option>
            <option value="REQUIRES_ACTION">Requer ação</option>
          </select>
        </div>
        {error && <p className="mp-alert" role="alert">{error}</p>}
        {notice && <p className="mp-notice" role="status">{notice}</p>}
        {loading ? <p className="muted">Carregando fila de habilitação…</p> : data ? (
          <>
            <dl className="facts">
              {data.indicators.map((item) => (
                <div key={item.code}><dt>{item.label}</dt><dd>{item.count}</dd></div>
              ))}
            </dl>
            {data.items.length === 0 ? <p className="muted">Nenhum organizador nesta fila.</p> : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Organizador</th><th>Cadastro</th><th>KYC</th><th>Conta</th><th>Versão</th><th></th></tr></thead>
                  <tbody>
                    {data.items.map((item) => (
                      <tr key={item.organizerId}>
                        <td>{item.tradeName ?? item.legalName}</td>
                        <td><span className="badge">{ONS_LABEL[item.onboardingStatus] ?? item.onboardingStatus}</span> <small>{item.registrationType}</small></td>
                        <td>{KYC_LABEL[item.kycStatus] ?? item.kycStatus}</td>
                        <td>{item.payoutEnabled ? 'Habilitado' : item.accountValidated ? 'Validado (desabilitado)' : 'Desabilitado'}</td>
                        <td>{item.version}</td>
                        <td><button type="button" className="secondary" onClick={() => void select(item.organizerId)}>Ver</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : <p className="muted">Erro ao carregar fila.</p>}
      </section>

      {selectedItem && detail && (
        <section className="mp-admin-section" aria-labelledby="onboarding-detail-title">
          <h2 id="onboarding-detail-title">Detalhe — {selectedItem.tradeName ?? selectedItem.legalName}</h2>
          <dl className="facts">
            <div><dt>Cadastro</dt><dd>{ONS_LABEL[detail.onboardingStatus] ?? detail.onboardingStatus}</dd></div>
            <div><dt>Tipo</dt><dd>{detail.registrationType}</dd></div>
            <div><dt>Representante</dt><dd>{detail.representativeName ?? '—'}</dd></div>
            <div><dt>Versão</dt><dd>{detail.version}</dd></div>
            <div><dt>KYC</dt><dd>{detail.kyc ? (KYC_LABEL[detail.kyc.status] ?? detail.kyc.status) : 'Sem caso'}</dd></div>
            <div><dt>Notas</dt><dd>{detail.validationNotes ?? '—'}</dd></div>
          </dl>

          {canManage && (
            <form className="form-grid" onSubmit={(event) => event.preventDefault()}>
              <div className="mp-form-grid">
                <button type="button" disabled={busy !== null} onClick={() => void act('approve')}>Aprovar</button>
                <button type="button" className="secondary" disabled={busy !== null} onClick={() => void act('reject')}>Rejeitar</button>
                <button type="button" className="secondary" disabled={busy !== null} onClick={() => void act('complement')}>Solicitar complementação</button>
                <button type="button" className="secondary" disabled={busy !== null || !blockReason.trim()} onClick={() => void act('block')}>Bloquear</button>
                <button type="button" className="secondary" disabled={busy !== null} onClick={() => void act('unblock')}>Desbloquear</button>
                <button type="button" className="secondary" disabled={busy !== null} onClick={() => void startKyc()}>Iniciar KYC</button>
              </div>
              <label>Nota / motivo (rejeitar · complementar)<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} /></label>
              <label>Motivo do bloqueio<input value={blockReason} onChange={(e) => setBlockReason(e.target.value)} maxLength={2000} /></label>
            </form>
          )}

          {canManage && detail.kyc && (
            <div className="mp-form-grid">
              <button type="button" disabled={busy !== null} onClick={() => void simulateKyc('PASSED')}>Simular KYC aprovado (TEST)</button>
              <button type="button" className="secondary" disabled={busy !== null} onClick={() => void simulateKyc('FAILED')}>Simular KYC rejeitado (TEST)</button>
              <button type="button" className="secondary" disabled={busy !== null} onClick={() => void simulateKyc('REQUIRES_ACTION')}>Simular KYC requer ação (TEST)</button>
              <button type="button" className="secondary" disabled={busy !== null} onClick={() => void reviewKycManual('PASSED')}>Revisão manual: aprovar</button>
              <button type="button" className="secondary" disabled={busy !== null} onClick={() => void reviewKycManual('FAILED')}>Revisão manual: rejeitar</button>
            </div>
          )}

          {canManage && (
            <form onSubmit={submitRegistration} className="mp-form-grid">
              <h3 className="muted">Atualizar dados cadastral</h3>
              <label>Tipo<select value={regForm.registrationType} onChange={(e) => setRegForm((prev) => ({ ...prev, registrationType: e.target.value }))}><option value="PJ">PJ</option><option value="PF">PF</option></select></label>
              <label>Representante<input value={regForm.representativeName} onChange={(e) => setRegForm((prev) => ({ ...prev, representativeName: e.target.value }))} maxLength={200} /></label>
              <label>Documento do representante<input value={regForm.representativeDocument} onChange={(e) => setRegForm((prev) => ({ ...prev, representativeDocument: e.target.value }))} maxLength={64} placeholder="••••" /></label>
              <label>Notas<input value={regForm.validationNotes} onChange={(e) => setRegForm((prev) => ({ ...prev, validationNotes: e.target.value }))} maxLength={2000} /></label>
              <button disabled={busy !== null} type="submit">Atualizar registro</button>
            </form>
          )}

          <form onSubmit={submitCorrection} className="mp-form-grid">
            <h3 className="muted">Solicitar correção cadastral</h3>
            <label>Motivo<input value={correctionReason} onChange={(e) => setCorrectionReason(e.target.value)} required minLength={3} maxLength={2000} /></label>
            <button disabled={busy !== null} type="submit">Solicitar correção</button>
          </form>

          {(detail.corrections ?? []).length > 0 && (
            <div>
              <h3 className="muted">Correções</h3>
              <ul className="audit-list">
                {detail.corrections.map((correction: CorrectionRequestPresentation) => (
                  <li key={correction.id}>
                    <strong><span className="badge">{correction.status}</span> {correction.reason}</strong>
                    {correction.status === 'REQUESTED' && canManage && (
                      <>
                        <button type="button" className="secondary" disabled={busy !== null} onClick={() => void reviewCorrectionAction(correction.id, true)}>Aceitar</button>
                        <button type="button" className="secondary" disabled={busy !== null} onClick={() => void reviewCorrectionAction(correction.id, false)}>Rejeitar</button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <h3 className="muted">Histórico cadastral</h3>
            {history.length === 0 ? <p className="muted">Sem eventos ainda.</p> : (
              <ul className="audit-list">
                {history.map((event) => (
                  <li key={event.id}><strong>{event.type}</strong><small>{new Date(event.createdAt).toLocaleString('pt-BR')}</small></li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
    </>
  );
}
