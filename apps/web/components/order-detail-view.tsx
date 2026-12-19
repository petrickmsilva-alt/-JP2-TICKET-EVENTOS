'use client';

import { BuyerPage } from './buyer-page';
import { OrderDetail } from './order-detail';

export function OrderDetailView({ orderId }: { orderId: string }) {
  return <BuyerPage title="Detalhes do pedido">{(session, reloadKey) => <OrderDetail orderId={orderId} session={session} reloadKey={reloadKey} />}</BuyerPage>;
}
