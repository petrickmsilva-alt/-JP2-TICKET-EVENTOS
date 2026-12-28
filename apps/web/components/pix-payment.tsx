import type { CommercePix } from '../lib/commerce';

function safeProviderUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : null;
  } catch { return null; }
}

export function PixPayment({ payment }: { payment: CommercePix }) {
  const ticketUrl = safeProviderUrl(payment.ticketUrl);
  return <section className="mp-info-panel" aria-labelledby="pix-title">
    <h2 id="pix-title">Pix gerado — pagamento não confirmado</h2>
    <p className="mp-notice">Estado do pagamento: <strong>{payment.status}</strong>. {payment.confirmation === 'SERVER_RECONCILIATION_REQUIRED' ? 'A venda será confirmada somente pela reconciliação do servidor.' : payment.confirmation}</p>
    {payment.qrCodeBase64 && <>
      {/* The API supplies a base64 raster image; the MIME type is fixed here. */}
      <img className="pix-code" alt="QR Code Pix do pedido" src={`data:image/png;base64,${payment.qrCodeBase64}`} />
    </>}
    {payment.qrCode && <label>Pix copia e cola<textarea readOnly rows={5} value={payment.qrCode} onFocus={(event) => event.target.select()} /></label>}
    {ticketUrl && <p><a href={ticketUrl} target="_blank" rel="noopener noreferrer nofollow">Abrir página oficial do pagamento</a></p>}
    {!payment.qrCode && !payment.qrCodeBase64 && !ticketUrl && <p className="muted">Nenhuma credencial Pix está disponível. Atualize o pedido ou contate o suporte com a referência exibida.</p>}
    <p className="muted">Pagar, abrir este link ou apresentar um QR Code não confirma a venda. Use “Atualizar com o servidor” e aguarde o estado confirmado.</p>
  </section>;
}
