import { TicketsView } from '../../../components/tickets-view';

export default async function TicketsPage({ searchParams }: { searchParams: Promise<{ pedido?: string }> }) {
  const { pedido } = await searchParams;
  const orderId = pedido && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(pedido) ? pedido : undefined;
  return <TicketsView {...(orderId ? { orderId } : {})} />;
}
