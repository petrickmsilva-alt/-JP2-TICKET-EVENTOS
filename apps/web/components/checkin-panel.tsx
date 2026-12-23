'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionResponse, CheckinResult, CheckinStats, CheckinLogEntry } from '@jp2/contracts';
import { ApiError, apiFetch } from '../lib/api';
import { checkinStats, listCheckinLogs, validateCheckin } from '../lib/checkin';

declare global {
  interface Window {
    BarcodeDetector?: new (options: { formats: string[] }) => {
      detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
    };
  }
}

const outcomeLabels: Record<string, string> = {
  SUCCESS: 'Entrada confirmada',
  DUPLICATE: 'Entrada já registrada',
  BLOCKED: 'Bloqueado',
  INVALID: 'Credencial inválida',
};

const outcomeClasses: Record<string, string> = {
  SUCCESS: '',
  DUPLICATE: 'warning',
  BLOCKED: 'warning',
  INVALID: 'warning',
};

const credentialPattern = /^[A-Za-z0-9_-]{43}$/u;

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return `${error.problem.detail} [${error.problem.code}]`;
  return error instanceof Error ? error.message : 'Erro inesperado.';
}

interface EventOption {
  id: string;
  title: string;
  slug: string;
}

export function CheckinPanel() {
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [credential, setCredential] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CheckinResult | null>(null);
  const [cameraBusy, setCameraBusy] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [events, setEvents] = useState<EventOption[] | null>(null);
  const [selectedEventId, setSelectedEventId] = useState('');
  const [manualEventId, setManualEventId] = useState('');
  const [stats, setStats] = useState<CheckinStats | null>(null);
  const [logs, setLogs] = useState<CheckinLogEntry[] | null>(null);
  const [logsBusy, setLogsBusy] = useState(false);
  const [eventsBusy, setEventsBusy] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scannerLock = useRef(false);
  const intervalRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch<SessionResponse>('/auth/session')
      .then((result) => { if (active) setSession(result); })
      .catch(() => { if (active) setSession(null); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, []);

  const stopScanner = useCallback(() => {
    if (intervalRef.current !== null) { window.clearInterval(intervalRef.current); intervalRef.current = null; }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraActive(false);
  }, []);

  useEffect(() => () => { stopScanner(); }, [stopScanner]);

  const canValidate = Boolean(session?.permissions.includes('checkin.validate.human'));
  const canReadLogs = Boolean(session?.permissions.includes('checkin.logs.read'));
  const canListEvents = Boolean(session?.permissions.includes('events.read.internal'));

  const runValidate = useCallback(async (rawCredential: string) => {
    const value = rawCredential.trim();
    if (!credentialPattern.test(value)) {
      setError('Credencial inválida: deve ter exatamente 43 caracteres no formato de ingresso.');
      return;
    }
    setBusy(true); setError(null); setResult(null);
    try {
      const response = await validateCheckin(value);
      setResult(response);
      setCredential('');
    } catch (reason) {
      setError(errorMessage(reason));
    } finally { setBusy(false); }
  }, []);

  const startScanner = useCallback(async () => {
    setCameraError(null);
    if (!window.BarcodeDetector || !navigator.mediaDevices?.getUserMedia) {
      setCameraError('Scanner indisponível neste navegador. Cole a credencial manualmente abaixo.');
      return;
    }
    setCameraBusy(true);
    try {
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) throw new Error('Vídeo indisponível');
      video.srcObject = stream;
      await video.play();
      setCameraActive(true);
      scannerLock.current = false;
      intervalRef.current = window.setInterval(() => {
        void detector.detect(video).then((codes) => {
          const first = codes[0];
          const value = first?.rawValue;
          if (scannerLock.current || !value || !credentialPattern.test(value)) return;
          scannerLock.current = true;
          stopScanner();
          void runValidate(value);
        }).catch(() => { /* detection is best-effort; keep looping silently */ });
      }, 300);
    } catch (err) {
      stopScanner();
      const name = err instanceof DOMException ? err.name : null;
      setCameraError(name === 'NotAllowedError' || name === 'NotFoundError'
        ? `Câmera indisponível (${name}). Cole a credencial manualmente abaixo.`
        : 'Não foi possível iniciar o scanner. Cole a credencial manualmente abaixo.');
    } finally { setCameraBusy(false); }
  }, [runValidate, stopScanner]);

  const loadEvents = useCallback(async () => {
    if (!canListEvents) return;
    setEventsBusy(true); setError(null);
    try {
      const result = await apiFetch<{ items?: Array<{ id: string; title: string; slug: string }> }>('/events?limit=50');
      setEvents(result.items ?? []);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally { setEventsBusy(false); }
  }, [canListEvents]);

  useEffect(() => { void loadEvents(); }, [loadEvents]);

  const effectiveEventId = events ? selectedEventId : manualEventId;

  const loadLogs = useCallback(async (eventId: string) => {
    setLogsBusy(true); setError(null);
    try {
      const query = eventId ? { eventId, limit: 20 } : { limit: 20 };
      const logsResult = await listCheckinLogs(query);
      setLogs(logsResult.data);
      if (eventId) setStats(await checkinStats(eventId)); else setStats(null);
    } catch (reason) {
      setError(errorMessage(reason)); setStats(null);
    } finally { setLogsBusy(false); }
  }, []);

  useEffect(() => {
    if (!canReadLogs) return;
    void loadLogs(effectiveEventId);
  }, [canReadLogs, effectiveEventId, loadLogs]);

  async function logout() {
    await apiFetch<void>('/auth/logout', { method: 'POST', body: {} }).catch(() => undefined);
    setSession(null);
  }

  const hasCameraSupport = typeof window !== 'undefined' && Boolean(window.BarcodeDetector) && Boolean(navigator.mediaDevices?.getUserMedia);

  return (
    <main className="container">
      <nav className="actions" aria-label="Navegação">
        <Link href="/">Início</Link>
        <Link href="/organizador">Área do organizador</Link>
        <Link href="/admin">Administração</Link>
      </nav>
      <header className="hero">
        <p className="eyebrow">JP2 BUSINESS HOLDINGS · MASTERPLAY · OPERAÇÃO</p>
        <h1>Check-in e registro de entrada</h1>
        <p>Valide ingressos por QR Code ou credencial e acompanhe o registro de entrada em tempo real.</p>
      </header>

      {error && <p className="alert" role="alert">{error}</p>}

      {checking ? <p className="card">Verificando sessão…</p> : !session ? (
        <section className="card" aria-labelledby="checkin-auth-title">
          <h2 id="checkin-auth-title">Sessão necessária</h2>
          <p>A validação de check-in exige uma sessão autenticada com MFA e os permissões <code>checkin.validate.human</code>/<code>checkin.logs.read</code>.</p>
          <p><Link href="/admin">Entrar no painel administrativo →</Link></p>
        </section>
      ) : (
        <>
          <section className="card" aria-labelledby="checkin-session-title">
            <div className="section-heading">
              <div>
                <h2 id="checkin-session-title">{session.user.fullName}</h2>
                <p>{session.user.email}</p>
              </div>
              <div className="actions"><button className="secondary" disabled={busy} onClick={() => void logout()}>Sair</button></div>
            </div>
            {session.mfaRequired && <p className="notice">Sessão sem MFA verificada. Finalize a verificação no <Link href="/admin">painel administrativo</Link> antes de operar.</p>}
          </section>

          {canValidate && (
            <section className="card" aria-labelledby="checkin-device-title">
              <h2 id="checkin-device-title">Leitura e validação</h2>
              {cameraError && <p className="alert" role="alert">{cameraError}</p>}
              <div className="form-grid">
                <label>
                  Credencial (43 caracteres)
                  <input
                    autoCapitalize="characters"
                    autoCorrect="off"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Cole a credencial do QR Code"
                    value={credential}
                    onChange={(event) => { setCredential(event.target.value); setError(null); }}
                  />
                </label>
                <button disabled={busy || !credential.trim()} onClick={() => void runValidate(credential)}>
                  {busy ? 'Validando…' : 'Validar credencial'}
                </button>
              </div>

              {hasCameraSupport && (
                <div style={{ marginTop: 18 }}>
                  {!cameraActive ? (
                    <button type="button" className="secondary" disabled={cameraBusy} onClick={() => void startScanner()}>
                      {cameraBusy ? 'Iniciando scanner…' : 'Abrir scanner da câmera'}
                    </button>
                  ) : (
                    <div className="batch">
                      <video ref={videoRef} playsInline muted style={{ maxWidth: '100%', borderRadius: 10, background: '#000' }} />
                      <div className="actions"><button type="button" className="secondary" onClick={stopScanner}>Parar scanner</button></div>
                    </div>
                  )}
                  <p className="muted">A câmera é usada apenas para leitura local do QR Code; nada é transmitido para terceiros além da validação segura.</p>
                </div>
              )}

              {result && (
                <article className="card" role="status" aria-live="polite" data-testid="checkin-result">
                  <div className="section-heading">
                    <h3>{outcomeLabels[result.outcome] ?? result.outcome}</h3>
                    <span className={`badge ${outcomeClasses[result.outcome] ?? ''}`}>{result.outcome}</span>
                  </div>
                  <dl className="facts">
                    {result.eventTitle && <div><dt>Evento</dt><dd>{result.eventTitle}</dd></div>}
                    {result.sector && <div><dt>Setor</dt><dd>{result.sector}</dd></div>}
                    {result.usedAt && <div><dt>Entrada em</dt><dd>{new Date(result.usedAt).toLocaleString('pt-BR')}</dd></div>}
                    {result.detailCode && <div><dt>Detalhe</dt><dd>{result.detailCode}</dd></div>}
                    <div><dt>Correlação</dt><dd><code>{result.correlationId}</code></dd></div>
                  </dl>
                </article>
              )}
            </section>
          )}

          {canReadLogs && (
            <section className="card" aria-labelledby="checkin-logs-title">
              <div className="section-heading">
                <div>
                  <h2 id="checkin-logs-title">Registro de entrada</h2>
                  <p>{events ? 'Filtrar por evento.' : 'Informe o UUID do evento para acompanhar o registro.'}</p>
                </div>
                <button className="secondary" type="button" disabled={logsBusy} onClick={() => void loadLogs(effectiveEventId)}>
                  {logsBusy ? 'Carregando…' : 'Atualizar'}
                </button>
              </div>

              {events ? (
                <label>
                  Evento
                  <select value={selectedEventId} disabled={eventsBusy} onChange={(event) => setSelectedEventId(event.target.value)}>
                    <option value="">Todos os eventos (escopo)</option>
                    {events.map((event) => <option key={event.id} value={event.id}>{event.title}</option>)}
                  </select>
                </label>
              ) : (
                <label>
                  ID do evento (UUID)
                  <input placeholder="UUID do evento" value={manualEventId} onChange={(event) => setManualEventId(event.target.value)} />
                </label>
              )}

              {stats && (
                <dl className="facts">
                  <div><dt>Total</dt><dd>{stats.total.toLocaleString('pt-BR')}</dd></div>
                  <div><dt>Confirmadas</dt><dd>{stats.success.toLocaleString('pt-BR')}</dd></div>
                  <div><dt>Duplicatas</dt><dd>{stats.duplicate.toLocaleString('pt-BR')}</dd></div>
                  <div><dt>Bloqueadas</dt><dd>{stats.blocked.toLocaleString('pt-BR')}</dd></div>
                  <div><dt>Inválidas</dt><dd>{stats.invalid.toLocaleString('pt-BR')}</dd></div>
                  <div><dt>Ingressos únicos</dt><dd>{stats.distinctTickets.toLocaleString('pt-BR')}</dd></div>
                </dl>
              )}

              {logs !== null && (
                logs.length ? (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Resultado</th><th>Ingresso</th><th>Detalhe</th><th>Registro</th></tr></thead>
                      <tbody>
                        {logs.map((entry) => (
                          <tr key={entry.id}>
                            <td><span className={`badge ${outcomeClasses[entry.outcome] ?? ''}`}>{outcomeLabels[entry.outcome] ?? entry.outcome}</span></td>
                            <td>{entry.ticketId ? <code>{entry.ticketId.slice(0, 8)}…</code> : '—'}</td>
                            <td>{entry.detailCode ?? '—'}</td>
                            <td>{new Date(entry.createdAt).toLocaleString('pt-BR')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <p className="muted">Nenhum registro de entrada ainda.</p>
              )}
              {logs === null && logsBusy && <p className="muted">Carregando registro…</p>}
            </section>
          )}

          {!canValidate && !canReadLogs && (
            <p className="notice">Sessão sem permissões de check-in (<code>checkin.validate.human</code>/<code>checkin.logs.read</code>).</p>
          )}
        </>
      )}
    </main>
  );
}
