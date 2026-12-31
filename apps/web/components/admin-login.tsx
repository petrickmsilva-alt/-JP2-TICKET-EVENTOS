'use client';

import { useState, type FormEvent } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError, apiFetch } from '../lib/api';
import { adminErrorMessage } from '../lib/admin-errors';
import { PasswordField } from './password-field';



/**
 * Password-recovery panel. Grounded EXCLUSIVELY in the account's original
 * MFA enrollment: verify the 6-digit code → receive a single-use short-lived
 * token (never shown, never stored) → submit the new password. The token is
 * held in a component variable only long enough to call the completion
 * endpoint; the server never hands it back and the UI never logs it.
 */
export function PasswordRecovery({
  compact = false,
  setError,
  onBack,
}: {
  compact?: boolean;
  setError: (message: string | null) => void;
  onBack: () => void;
}) {
  const [step, setStep] = useState<'mfa' | 'password'>('mfa');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState<string | null>(null);

  async function verifyMfa(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null);
    try {
      const result = await apiFetch<{ ok: boolean; token: string; expiresAt: string }>(
        '/auth/recovery/verify-mfa',
        { method: 'POST', body: { email, code } },
      );
      setToken(result.token);
      setCode('');
      setStep('password');
    } catch (reason) { setError(adminErrorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function complete(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (newPassword !== confirmPassword) {
      setError('As senhas não coincidem.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch<{ recoveryCompleted: boolean }>('/auth/recovery/complete', {
        method: 'POST',
        body: { email, token: token ?? '', newPassword, newPasswordConfirmation: confirmPassword },
      });
      // The account never enters the dashboard here: every previous session
      // was revoked and the admin logs in again normally with the new password.
      setToken(null); setCode(''); setNewPassword(''); setConfirmPassword('');
      setStep('mfa');
      onBack();
    } catch (reason) {
      const code = reason instanceof ApiError ? reason.problem.code : undefined;
      if (code === 'PASSWORD_SAME_AS_CURRENT') {
        // Corrigível: a senha que está sendo digitada é a configurada. A etapa
        // de nova senha fica aberta para corrigir a senha sem repetir a MFA.
        setError(adminErrorMessage(reason));
      } else {
        // Token expirado, consumido ou inválido: descarta o credential e volta
        // à etapa de verificação MFA para solicitar uma nova autorização.
        setToken(null); setCode(''); setNewPassword(''); setConfirmPassword('');
        setStep('mfa');
        setError(adminErrorMessage(reason));
      }
    } finally { setBusy(false); }
  }

  if (step === 'mfa') {
    return (
      <section className={`card mp-login-card mp-recovery-panel${compact ? ' mp-login-card--compact' : ''}`} aria-labelledby="recovery-title">
        <h2 id="recovery-title">Recuperar acesso</h2>
        <p className="muted">Use o código de 6 dígitos do autenticador já cadastrado na conta. O código é validado apenas no servidor.</p>
        <form onSubmit={verifyMfa} className="form-grid">
          <label>E-mail da conta<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label>Código de 6 dígitos<input inputMode="numeric" pattern="[0-9]{6}" required maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ''))} /></label>
          <button disabled={busy || code.length !== 6} type="submit">{busy ? 'Verificando…' : 'Verificar MFA'}</button>
        </form>
        <button type="button" className="mp-recovery-link" onClick={onBack}>← Voltar ao login</button>
      </section>
    );
  }

  return (
    <section className={`card mp-login-card mp-recovery-panel${compact ? ' mp-login-card--compact' : ''}`} aria-labelledby="recovery-password-title">
      <h2 id="recovery-password-title">Nova senha</h2>
      <p className="muted">MFA verificado neste momento. Defina a nova senha (mínimo de 12 caracteres, diferente da atual).</p>
      <form onSubmit={complete} className="form-grid">
        <PasswordField label="Nova senha" autoComplete="new-password" required minLength={12} value={newPassword} onChange={setNewPassword} name="newPassword" />
        <PasswordField label="Confirmar nova senha" autoComplete="new-password" required minLength={12} value={confirmPassword} onChange={setConfirmPassword} name="confirmPassword" />
        <button disabled={busy} type="submit">{busy ? 'Atualizando…' : 'Atualizar senha'}</button>
      </form>
      <button type="button" className="mp-recovery-link" onClick={onBack}>← Voltar ao login</button>
    </section>
  );
}

/**
 * Forced initial password change
 — shown when the director logs in with the
 * provisioned temporary password. The session is revoked server-side on success;
 * the client discards the session and re-authenticates with the new password.
 */
export function PasswordChangePanel({
  onComplete,
  setError,
}: {
  onComplete: () => void;
  setError: (message: string | null) => void;
}) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (newPassword !== confirmPassword) {
      setError('As senhas não coincidem.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch<{ passwordChanged: boolean }>('/auth/password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setCurrentPassword(''); setNewPassword(''); setConfirmPassword('');
      onComplete();
    } catch (reason) { setError(adminErrorMessage(reason)); }
    finally { setBusy(false); }
  }

  return (
    <section className="mfa-box" aria-labelledby="change-password-title">
      <h3 id="change-password-title">Definir nova senha</h3>
      <p className="muted">Esta conta foi provisionada com uma senha temporária. Defina uma senha pessoal antes de acessar o painel.</p>
      <form onSubmit={submit} className="form-grid">
        <PasswordField label="Senha atual" autoComplete="current-password" required minLength={12} value={currentPassword} onChange={setCurrentPassword} name="currentPassword" />
        <PasswordField label="Nova senha" autoComplete="new-password" required minLength={12} value={newPassword} onChange={setNewPassword} name="newPassword" />
        <PasswordField label="Confirmar nova senha" autoComplete="new-password" required minLength={12} value={confirmPassword} onChange={setConfirmPassword} name="confirmPassword" />
        <button disabled={busy} type="submit">{busy ? 'Alterando…' : 'Definir nova senha'}</button>
      </form>
    </section>
  );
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
  const [recovery, setRecovery] = useState(false);
  const [busy, setBusy] = useState(false);

  const mfaPending = Boolean(session?.mfaRequired && !session.user.mfaVerified);

  async function submitLogin(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null);
    try {
      const result = await apiFetch<SessionResponse>('/auth/login', { method: 'POST', body: { email, password } });
      onSession(result); setPassword(''); setMfaCode(''); setEnrollment(null);
    } catch (reason) { setError(adminErrorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function beginEnrollment() {
    setBusy(true); setError(null);
    try {
      const result = await apiFetch<{ provisioningUri: string }>('/auth/mfa/enroll', { method: 'POST', body: {} });
      setEnrollment(result.provisioningUri);
    } catch (reason) { setError(adminErrorMessage(reason)); }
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
    } catch (reason) { setError(adminErrorMessage(reason)); }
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

  if (recovery) {
    return (
      <PasswordRecovery
        compact={compact}
        onBack={() => setRecovery(false)}
        setError={setError}
      />
    );
  }

  return (
    <section className={`card mp-login-card${compact ? ' mp-login-card--compact' : ''}`} aria-labelledby="login-title">
      <h2 id="login-title">Entrar</h2>
      <form onSubmit={submitLogin} className="form-grid">
        <label>E-mail<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <PasswordField label="Senha" autoComplete="current-password" required minLength={12} value={password} onChange={setPassword} name="password" />
        <button disabled={busy} type="submit">Entrar com cookie HttpOnly</button>
        <button type="button" className="mp-recovery-link" onClick={() => setRecovery(true)}>Esqueceu sua senha? Recuperar acesso</button>
      </form>
      <p className="muted">{homologacaoMode
        ? 'Acesso privado por conta da homologação e MFA. A senha é fornecida pelo administrador da homologação e nunca é persistida pela web.'
        : 'Use somente as personas de desenvolvimento do seed local. A senha nunca é persistida pela web.'}</p>
    </section>
  );
}
