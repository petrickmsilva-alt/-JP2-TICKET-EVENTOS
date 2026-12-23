'use client';

import { BuyerPage } from './buyer-page';
import { OrderList } from './order-list';

export function OrdersView() {
  return <BuyerPage title="Meus pedidos">{(session, reloadKey) => <OrderList session={session} reloadKey={reloadKey} />}</BuyerPage>;
}
