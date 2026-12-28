'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { CommerceCatalog, SessionResponse } from '../lib/commerce';
import { buyerSession, checkoutCatalog, createOrder, logoutBuyer, money, readableError } from '../lib/commerce';
import { BuyerAuth } from './buyer-auth';
import { trackConversion } from '../lib/conversion';
import { OrderStatus } from './order-status';
import { PixPayment } from './pix-payment';

export function EventCheckout({ slug }: { slug: string }) {
  const router = useRouter();
  const [catalog, setCatalog] = useState<CommerceCatalog | null>(null);
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [order, setOrder] = useState<Awaited<ReturnType<typeof createOrder>> | null>(null);
  const [couponCode, setCouponCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idempotencyKeys = useRef(new Map<string, string>());
  const submitting = useRef(false);

  const loadCatalog = useCallback(async () => {
    setError(null);
    try { setCatalog(await checkoutCatalog(slug)); }
    catch (reason) { setError(readableError(reason)); }
  }, [slug]);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const campaign = (params.get('utm_campaign') ?? '').trim().toUpperCase();
      if (/^[A-Z0-9]([A-Z0-9-]{0,62}[A-Z0-9])?$/u.test(campaign) && campaign.length <= 64) {
        window.sessionStorage.setItem(`jp2.mkt.campaign.${slug}`, campaign);
      }
    } catch { /* Storage may be disabled; attribution is best-effort. */ }
  }, [slug]);

  useEffect(() => {
    let active = true;
    void loadCatalog();
    buyerSession().then((result) => {
      if (active && (!result.mfaRequired || result.user.mfaVerified)) setSession(result);
    }).catch(() => { /* Public catalog remains available without a session. */ })
      .finally(() => { if (active) setCheckingSession(false); });
    return () => { active = false; };
  }, [loadCatalog]);

  const selected = catalog?.sectors.flatMap((sector) => sector.ticketTypes.flatMap((type) => type.batches.flatMap((batch) =>
    (quantities[batch.id] ?? 0) > 0 ? [{ ticketBatchId: batch.id, quantity: quantities[batch.id]!, title: type.name, batch: batch.name, priceCents: batch.priceCents }] : [],
  ))) ?? [];
  const totalCents = selected.reduce((total, item) => total + item.priceCents * item.quantity, 0);

  async function submit(event: FormEvent) {
    event.preventDefault(); setError(null);
    if (!catalog || !session || selected.length === 0 || submitting.current) return;
    trackConversion(slug, 'checkout_start', `/eventos/${slug}`);
    const items = selected.map(({ ticketBatchId, quantity }) => ({ ticketBatchId, quantity }))
      .sort((left, right) => left.ticketBatchId.localeCompare(right.ticketBatchId));
    const campaignCode = (() => { try { return window.sessionStorage.getItem(`jp2.mkt.campaign.${slug}`); } catch { return null; } })();
    const fingerprint = JSON.stringify({ buyerId: session.user.id, eventId: catalog.id, items, couponCode: couponCode.trim() || null, campaignCode: campaignCode ?? null });
    const storageKey = `jp2.checkout.${fingerprint}`;
    let key = idempotencyKeys.current.get(fingerprint) ?? null;
    if (!key) {
      try { key = window.sessionStorage.getItem(storageKey); } catch { /* Memory still protects retries in this page. */ }
    }
    if (!key || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(key)) key = crypto.randomUUID();
    idempotencyKeys.current.set(fingerprint, key);
    try { window.sessionStorage.setItem(storageKey, key); } catch { /* Storage may be disabled; the in-memory key remains stable. */ }
    submitting.current = true; setBusy(true);
    try {
      const result = await createOrder({ eventId: catalog.id, items, campaignCode: campaignCode ?? undefined, couponCode: couponCode.trim() || undefined }, key);
      idempotencyKeys.current.delete(fingerprint);
      try { window.sessionStorage.removeItem(storageKey); } catch { /* Nothing sensitive is persisted. */ }
      setOrder(result);
      await loadCatalog();
      router.push(`/pedidos/${result.order.id}`);
    } catch (reason) { setError(readableError(reason)); }
    finally { submitting.current = false; setBusy(false); }
  }

  async function logout() {
    setBusy(true); setError(null);
    try { await logoutBuyer(); setSession(null); setOrder(null); }
    catch (reason) { setError(readableError(reason)); }
    finally { setBusy(false); }
  }

  return (
    <section className="mp-checkout" id="checkout" aria-labelledby="catalog-title">
      <ol className="mp-checkout-steps" aria-label="Etapas da compra">
        <li className="is-active"><span aria-hidden="true">1</span>Ingressos</li>
        <li><span aria-hidden="true">2</span>Comprador</li>
        <li><span aria-hidden="true">3</span>Pagamento</li>
      </ol>

      {catalog?.isFictitious && <p className="notice"><strong>Evento homologação:</strong> ambiente de teste, sem cobrança real.</p>}
      {error && <p className="alert" role="alert">{error}</p>}

      {!catalog ? <p className="card">Carregando disponibilidade…</p> : (
        <>
          <section className="card mp-checkout-pick" aria-labelledby="catalog-title">
            <h2 id="catalog-title">Escolha seus ingressos</h2>
            {catalog.sectors.map((sector) => (
              <section key={sector.id} aria-label={sector.name}>
                <h3>{sector.name}</h3>
                {sector.ticketTypes.map((type) => (
                  <div className="ticket-type" key={type.id}>
                    <h4>{type.name}</h4>
                    <p>{type.description}</p>
                    {type.batches.map((batch) => {
                      const quantity = quantities[batch.id] ?? 0;
                      const unavailable = !catalog.onSale || !batch.onSale || batch.availableQuantity <= 0;
                      return (
                        <div className="batch" key={batch.id}>
                          <div>
                            <strong>{batch.name}</strong>
                            <small>{money(batch.priceCents)} · {batch.availableQuantity} disponíveis</small>
                          </div>
                          <label>Quantidade
                            <input aria-label={`Quantidade: ${type.name}, ${batch.name}`} type="number" min={0} max={Math.min(10, type.maxQuantityPerOrder ?? 10, batch.availableQuantity)} disabled={unavailable} value={quantity} onChange={(event) => setQuantities((current) => ({ ...current, [batch.id]: Math.max(0, Math.min(Number(event.target.value) || 0, 10, type.maxQuantityPerOrder ?? 10, batch.availableQuantity)) }))} />
                          </label>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </section>
            ))}
          </section>

          {selected.length > 0 && (
            <form className="card summary mp-checkout-summary" onSubmit={submit} aria-label="Resumo do pedido">
              <h2>Resumo do pedido</h2>
              {selected.map((item) => (
                <p key={item.ticketBatchId}>{item.quantity} × {item.title} / {item.batch} <strong>{money(item.priceCents * item.quantity)}</strong></p>
              ))}
              <label>Cupom (opcional)
                <input autoCapitalize="characters" maxLength={64} placeholder="WELCOME10" value={couponCode} onChange={(event) => setCouponCode(event.target.value.toUpperCase())} />
              </label>
              <p className="muted">O cupom é validado no servidor: se for válido, o valor fica snapshotado no pedido.</p>
              <p className="total">Total: {money(totalCents)}</p>
              {session
                ? <><p>Comprador: {session.user.email}</p><button disabled={busy || !catalog.onSale} type="submit">{catalog.isFictitious ? 'Reservar evento homologação' : 'Reservar e gerar Pix em TEST'}</button></>
                : <p className="notice">Entre ou crie sua conta abaixo para continuar. A reserva só é criada após a autenticação.</p>}
            </form>
          )}
        </>
      )}

      {!checkingSession && (session ? (
        <section className="card" aria-label="Sessão do comprador">
          <div className="section-heading"><div><h2>Sessão do comprador</h2><p>{session.user.email}</p></div><button className="secondary" disabled={busy} onClick={logout}>Sair</button></div>
        </section>
      ) : (
        <BuyerAuth busy={busy} setBusy={setBusy} onSession={(result) => { setSession(result); setError(null); }} />
      ))}

      {order && <>
        <OrderStatus order={order.order} />
        {order.payment && <PixPayment payment={order.payment} />}
      </>}
    </section>
  );
}
