'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import type { CommerceOrder, CommercePix, SessionResponse } from '../lib/commerce';
import { ApiError, getOrder, getPix, money, readableError, refreshOrder } from '../lib/commerce';
import { OrderStatus } from './order-status';
import { PixPayment } from './pix-payment';

export function OrderDetail({ orderId, session, reloadKey }: { orderId: string; session: SessionResponse; reloadKey: number }) {
  const [order, setOrder] = useState<CommerceOrder | null>(null);
  const [pix, setPix] = useState<CommercePix | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const result = await getOrder(orderId);
      setOrder(result);
      try { setPix((await getPix(orderId)).payment); }
      catch (reason) {
        if (reason instanceof ApiError && reason.problem.status === 404 && reason.problem.code === 'PIX_CREDENTIAL_NOT_AVAILABLE') setPix(null);
        else throw reason;
      }
    } catch (reason) { setError(readableError(reason)); }
    finally { setLoading(false); }
  }, [orderId]);

  useEffect(() => { void load(); }, [load, session.user.id, reloadKey]);

  async function refresh() {
    setBusy(true); setError(null);
    try {
      const result = await refreshOrder(orderId);
      setOrder(result.order);
      try { setPix((await getPix(orderId)).payment); } catch (reason) {
        if (reason instanceof ApiError && reason.problem.status === 404) setPix(null);
        else throw reason;
      }
    } catch (reason) { setError(readableError(reason)); }
    finally { setBusy(false); }
  }

  if (loading) return <p className="card">Carregando pedido…</p>;
  if (error) return <p className="alert" role="alert">{error}</p>;
  if (!order) return null;
  return <>
    <OrderStatus order={order} />
    <div className="actions"><button disabled={busy} onClick={refresh}>{busy ? 'Consultando Mercado Pago…' : 'Atualizar com o servidor'}</button>
      {order.status === 'PAID' && <Link className="button" href={`/ingressos?pedido=${order.id}`}>Ver ingressos</Link>}</div>
    {pix && <PixPayment payment={pix} />}
    {order.items && <section className="card"><h2>Itens</h2><div className="table-wrap"><table><thead><tr><th>Ingresso</th><th>Lote</th><th>Quantidade</th><th>Total</th></tr></thead><tbody>
      {order.items.map((item) => <tr key={item.id}><td>{item.ticketTypeName}</td><td>{item.batchName}</td><td>{item.quantity}</td><td>{money(item.totalCents)}</td></tr>)}
    </tbody></table></div></section>}
    {order.items && <section className="card"><h2>Resumo</h2><dl className="facts">
      <div><dt>Subtotal</dt><dd>{money(order.baseAmountCents)}</dd></div>
      {order.discountAmountCents > 0 && <div><dt>Cupom {order.couponCode}</dt><dd>−{money(order.discountAmountCents)}</dd></div>}
      {order.campaignCode && <div><dt>Campanha</dt><dd>{order.campaignCode}</dd></div>}
      <div><dt>Total</dt><dd>{money(order.totalCents)}</dd></div>
    </dl></section>}
  </>;
}
