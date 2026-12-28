'use client';

import { useState, type FormEvent } from 'react';
import { subscribeNewsletter, unsubscribeNewsletter } from '../lib/marketplace';
import { ApiError } from '../lib/api';

/**
 * Newsletter signup + unsubscribe. Consent is explicit in the UI and in the
 * contract (consent literal true); newsletter never sends until consent is
 * recorded. The API returns a neutral response for unsubscribe.
 */
export function NewsletterForm({ compact = false, bare = false }: { compact?: boolean; bare?: boolean }) {
  const [email, setEmail] = useState('');
  const [consent, setConsent] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function subscribe(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    if (!consent) { setMessage({ kind: 'error', text: 'O consentimento é obrigatório para receber novidades.' }); return; }
    setBusy(true);
    try {
      await subscribeNewsletter(email.trim().toLowerCase());
      setMessage({ kind: 'success', text: 'Inscrição registrada. Você receberá apenas comunicações com consentimento explícito.' });
      setEmail(''); setConsent(false);
    } catch (reason) {
      setMessage({ kind: 'error', text: reason instanceof ApiError ? reason.problem.detail : 'Não foi possível registrar a inscrição.' });
    } finally { setBusy(false); }
  }

  async function unsubscribe(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    setBusy(true);
    try {
      await unsubscribeNewsletter(email.trim().toLowerCase());
      setMessage({ kind: 'info', text: 'Preferência desativada. Não recebemos mais novidades para este e-mail.' });
    } catch (reason) {
      setMessage({ kind: 'error', text: reason instanceof ApiError ? reason.problem.detail : 'Não foi possível descadastrar.' });
    } finally { setBusy(false); }
  }

  const Wrapper = bare ? 'div' : 'section';
  const wrapperProps = bare ? { className: 'mp-newsletter-bare' } : { 'className': 'card newsletter-section', 'aria-labelledby': 'newsletter-title' };
  return <Wrapper {...wrapperProps}>
    {!bare && <h2 id="newsletter-title">Novidades e ofertas</h2>}
    {!bare && <p className="muted">Receba novidades e ofertas de eventos. Nenhum envio ocorre sem seu consentimento explícito.</p>}
    <form onSubmit={subscribe} className="inline-form">
      <label>E-mail<input type="email" inputMode="email" autoComplete="email" required aria-label="E-mail para novidades" placeholder="seu@email.com" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      <label className="checkbox-label"><input type="checkbox" required checked={consent} onChange={(event) => setConsent(event.target.checked)} /> Autorizo o recebimento de novidades com consentimento explícito.</label>
      <button type="submit" disabled={busy || !email.trim() || !consent}>{compact ? 'Cadastrar' : 'Cadastrar novidades'}</button>
    </form>
    <form onSubmit={unsubscribe} className="inline-form subtle">
      <button type="submit" className="secondary" disabled={busy || !email.trim()}>Cancelar inscrição neste e-mail</button>
    </form>
    {message && <p className={message.kind === 'error' ? 'mp-alert' : 'mp-notice'} role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</p>}
  </Wrapper>;
}
