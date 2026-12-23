'use client';

import { BuyerPage } from './buyer-page';
import { TicketList } from './ticket-list';

export function TicketsView({ orderId }: { orderId?: string }) {
  return <BuyerPage title="Meus ingressos">{(session, reloadKey) => <TicketList session={session} reloadKey={reloadKey} {...(orderId ? { orderId } : {})} />}</BuyerPage>;
}
