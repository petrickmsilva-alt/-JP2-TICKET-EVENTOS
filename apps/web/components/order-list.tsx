'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { CommerceOrder, SessionResponse } from '../lib/commerce';
import { listOrders, money, readableError } from '../lib/commerce';

export function OrderList({ session, reloadKey }: { session: SessionResponse; reloadKey: number }) {
  const [orders, setOrders] = useState<CommerceOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true); setError(null);
    listOrders().then((result) => { if (active) setOrders(result.data); })
      .catch((reason) => { if (active) setError(readableError(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [session.user.id, reloadKey]);

  if (loading) return <p className="card">Carregando pedidos…</p>;
  if (error) return <p className="alert" role="alert">{error}</p>;
  if (!orders.length) return <p className="card">Nenhum pedido encontrado para esta conta.</p>;
  return <section className="card" aria-labelledby="orders-title"><h2 id="orders-title">Pedidos</h2><div className="table-wrap"><table>
    <thead><tr><th>Pedido</th><th>Evento</th><th>Total</th><th>Estado</th><th>Pagamento</th><th /></tr></thead>
    <tbody>{orders.map((order) => <tr key={order.id}>
      <td>{order.orderNumber}<small>{order.id}</small></td>
      <td>{order.event?.title ?? order.eventId}</td><td>{money(order.totalCents)}</td><td>{order.status}</td><td>{order.payment?.status ?? '—'}</td>
      <td><Link href={`/pedidos/${order.id}`}>Abrir</Link></td>
    </tr>)}</tbody>
  </table></div></section>;
}
