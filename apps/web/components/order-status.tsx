import type { CommerceOrder } from '../lib/commerce';
import { money } from '../lib/commerce';

const labels: Record<string, string> = {
  PENDING_PAYMENT: 'Aguardando pagamento', PAYMENT_REVIEW: 'Verificação do pagamento',
  PAID: 'Pagamento confirmado', CANCELLED: 'Pedido cancelado', EXPIRED: 'Reserva expirada', REFUNDED: 'Reembolsado',
};

export function OrderStatus({ order }: { order: CommerceOrder }) {
  return <article className="card" data-testid="order-status">
    <div className="section-heading">
      <div><p className="eyebrow">PEDIDO {order.id}</p><h2>{labels[order.status] ?? order.status}</h2></div>
      <strong>{money(order.totalCents)}</strong>
      {order.campaignCode && <span className="badge">Campanha {order.campaignCode}</span>}
      {order.discountAmountCents > 0 && <span className="muted">Cupom {order.couponCode}: −{money(order.discountAmountCents)}</span>}
    </div>
    <dl className="facts">
      <div><dt>Pagamento</dt><dd>{order.payment?.status ?? 'Não criado'}</dd></div>
      <div><dt>Reserva</dt><dd>{order.inventoryStatus}</dd></div>
      {order.expiresAt && <div><dt>Expira em</dt><dd>{new Date(order.expiresAt).toLocaleString('pt-BR')}</dd></div>}
      {order.paidAt && <div><dt>Confirmado em</dt><dd>{new Date(order.paidAt).toLocaleString('pt-BR')}</dd></div>}
    </dl>
    {order.payment?.statusDetail && <p className="notice">Detalhe da reconciliação: {order.payment.statusDetail}</p>}
    <p className="muted">Somente a confirmação do servidor após consulta ao Mercado Pago altera este pedido para pago. O retorno do navegador, o QR Code e o link do Pix não confirmam a venda.</p>
  </article>;
}
