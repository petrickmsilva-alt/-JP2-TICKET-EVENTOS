'use client';

import { useState, type FormEvent } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError, apiFetch } from '../lib/api';

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return `${error.problem.detail} [${error.problem.code}]`;
  return error instanceof Error ? error.message : 'Unexpected error';
}

/**
 * Admin login + MFA flow — same endpoints and rules as before, extracted so
 * the shell can render it in one or the other state. Never persists passwords.
 */
export function AdminLogin({
  session = null,
  homologacaoMode = false,
  onSession,
  setError,
  compact = false,
}: {
  session?: SessionResponse | null;
  homologacaoMode?: boolean;
  onSession: (session: SessionResponse) => void;
  setError: (message: string | null) => void;
  compact?: boolean;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [enrollment, setEnrollment] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const mfaPending = Boolean(session?.mfaRequired && !session.user.mfaVerified);

  async function submitLogin(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null);
    try {
      const result = await apiFetch<SessionResponse>('/auth/login', { method: 'POST', body: { email, password } });
      onSession(result); setPassword(''); setMfaCode(''); setEnrollment(null);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function beginEnrollment() {
    setBusy(true); setError(null);
    try {
      const result = await apiFetch<{ provisioningUri: string }>('/auth/mfa/enroll', { method: 'POST', body: {} });
      setEnrollment(result.provisioningUri);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function confirmMfa(event: FormEvent, verifying: boolean) {
    event.preventDefault();
    setBusy(true); setError(null);
    try {
      const result = await apiFetch<SessionResponse>(verifying ? '/auth/mfa/verify' : '/auth/mfa/confirm', {
        method: 'POST', body: { code: mfaCode },
      });
      onSession(result); setMfaCode(''); setEnrollment(null);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  if (session && mfaPending) {
    return (
      <div className="mfa-box">
        <h3>Verificação MFA necessária</h3>
        {session.mfaEnrollmentRequired && !enrollment && (
          <button type="button" disabled={busy} onClick={beginEnrollment}>Configurar TOTP</button>
        )}
        {enrollment && <label>URI de provisionamento<textarea readOnly rows={3} value={enrollment} /></label>}
        {(!session.mfaEnrollmentRequired || enrollment) && (
          <form onSubmit={(event) => confirmMfa(event, !enrollment)} className="form-grid">
            <label>Código de 6 dígitos<input inputMode="numeric" pattern="[0-9]{6}" required value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} /></label>
            <button disabled={busy} type="submit">{enrollment ? 'Confirmar configuração' : 'Verificar MFA'}</button>
          </form>
        )}
      </div>
    );
  }

  return (
    <section className={`card mp-login-card${compact ? ' mp-login-card--compact' : ''}`} aria-labelledby="login-title">
      <h2 id="login-title">Entrar</h2>
      <form onSubmit={submitLogin} className="form-grid">
        <label>E-mail<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Senha<input type="password" autoComplete="current-password" required minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <button disabled={busy} type="submit">Entrar com cookie HttpOnly</button>
      </form>
      <p className="muted">{homologacaoMode
        ? 'Acesso privado por conta da homologação e MFA. A senha é fornecida pelo administrador da homologação e nunca é persistida pela web.'
        : 'Use somente as personas de desenvolvimento do seed local. A senha nunca é persistida pela web.'}</p>
    </section>
  );
}
