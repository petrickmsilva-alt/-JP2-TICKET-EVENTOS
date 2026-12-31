'use client';

import { useState, type FormEvent } from 'react';
import type { SessionResponse } from '../lib/commerce';
import { confirmMfa, enrollMfa, loginBuyer, readableError, registerBuyer, verifyMfa } from '../lib/commerce';
import { PasswordField } from './password-field';

export function BuyerAuth({ onSession, busy, setBusy }: {
  onSession: (session: SessionResponse) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const [registering, setRegistering] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [enrollment, setEnrollment] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(null);
    try {
      const result = registering
        ? await registerBuyer({ email, password, fullName })
        : await loginBuyer({ email, password });
      setPassword('');
      if (result.mfaRequired && !result.user.mfaVerified) setSession(result);
      else onSession(result);
    } catch (reason) { setError(readableError(reason)); }
    finally { setBusy(false); }
  }

  async function verify(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(null);
    try {
      const result = enrollment ? await confirmMfa(mfaCode) : await verifyMfa(mfaCode);
      setMfaCode(''); setSession(null); setEnrollment(null); onSession(result);
    } catch (reason) { setError(readableError(reason)); }
    finally { setBusy(false); }
  }

  async function beginEnrollment() {
    setBusy(true); setError(null);
    try { setEnrollment((await enrollMfa()).provisioningUri); }
    catch (reason) { setError(readableError(reason)); }
    finally { setBusy(false); }
  }

  if (session) return <section className="card" aria-labelledby="mfa-title">
    <h2 id="mfa-title">Verificação em duas etapas</h2>
    <p>Digite o código do autenticador para acessar seus pedidos.</p>
    {error && <p className="alert" role="alert">{error}</p>}
    {session.mfaEnrollmentRequired && !enrollment && <button disabled={busy} onClick={beginEnrollment}>Configurar autenticador</button>}
    {enrollment && <label>URI de provisionamento do autenticador<textarea readOnly rows={3} value={enrollment} /></label>}
    {(!session.mfaEnrollmentRequired || enrollment) && <form className="form-grid" onSubmit={verify}>
      <label>Código de 6 dígitos<input autoFocus inputMode="numeric" pattern="[0-9]{6}" required value={mfaCode} onChange={(event) => setMfaCode(event.target.value)} /></label>
      <button disabled={busy} type="submit">{enrollment ? 'Confirmar configuração' : 'Verificar'}</button>
    </form>}
  </section>;

  return <section className="card" aria-labelledby="buyer-auth-title">
    <h2 id="buyer-auth-title">{registering ? 'Criar conta de comprador' : 'Entrar como comprador'}</h2>
    <p className="muted">Ambiente de teste: use somente dados sintéticos. A senha não fica salva no navegador.</p>
    {error && <p className="alert" role="alert">{error}</p>}
    <form className="form-grid" onSubmit={submit}>
      {registering && <label>Nome completo<input autoComplete="name" required maxLength={120} value={fullName} onChange={(event) => setFullName(event.target.value)} /></label>}
      <label>E-mail<input type="email" autoComplete="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      <PasswordField label="Senha" autoComplete={registering ? 'new-password' : 'current-password'} required minLength={12} maxLength={128} value={password} onChange={setPassword} name="password" />
      <button disabled={busy} type="submit">{registering ? 'Criar conta e entrar' : 'Entrar'}</button>
      <button className="secondary" disabled={busy} type="button" onClick={() => { setRegistering(!registering); setError(null); }}>
        {registering ? 'Já tenho conta' : 'Criar uma conta'}
      </button>
    </form>
  </section>;
}
