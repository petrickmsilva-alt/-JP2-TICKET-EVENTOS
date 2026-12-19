import { describe, expect, it } from 'vitest';
import { centsToDecimal, decimalToCents, mercadoPagoOrderSchema, type MercadoPagoOrder } from './mercado-pago.types';
import { verifyMercadoPagoOrder } from './payment-verification';

function remoteOrder(): MercadoPagoOrder {
  return mercadoPagoOrderSchema.parse({
    id: 'order_123', type: 'online', processing_mode: 'automatic',
    external_reference: 'jp2_0123456789abcdef0123456789abcdef',
    total_amount: '50.00', total_paid_amount: '50.00',
    status: 'processed', status_detail: 'accredited', currency: 'BRL', user_id: 'seller-1',
    transactions: {
      payments: [{
        id: 'payment_123', amount: '50.00', paid_amount: '50.00',
        status: 'processed', status_detail: 'accredited',
        payment_method: {
          id: 'pix', type: 'bank_transfer', qr_code: '00020101021226880014br.gov.bcb.pix',
          ticket_url: 'https://www.mercadopago.com.br/payments/123/ticket',
        },
      }],
      refunds: [], chargebacks: [],
    },
  });
}

const expected = {
  externalReference: 'jp2_0123456789abcdef0123456789abcdef',
  providerOrderId: 'order_123', providerPaymentId: 'payment_123',
  amount: 5_000n, currencyCode: 'BRL', sellerId: 'seller-1',
};

function pendingOrder(): MercadoPagoOrder {
  const order = remoteOrder();
  order.status = 'action_required';
  order.status_detail = 'waiting_transfer';
  order.total_paid_amount = '0.00';
  const payment = order.transactions.payments[0]!;
  payment.status = 'pending';
  payment.status_detail = 'waiting_transfer';
  payment.paid_amount = '0.00';
  return order;
}

describe('Mercado Pago order verification', () => {
  it('approves only exact IDs, BRL amounts and processed/accredited at both levels', () => {
    const result = verifyMercadoPagoOrder(remoteOrder(), expected);
    expect(result.kind).toBe('APPROVED');
    expect(result.detailCode).toBe('VERIFIED_PROCESSED_ACCREDITED');
  });

  it('does not treat QR code or ticket_url as proof of payment', () => {
    const order = pendingOrder();
    const result = verifyMercadoPagoOrder(order, expected);
    expect(result.kind).toBe('PENDING');
    expect(order.transactions.payments[0]!.payment_method.qr_code).toBeTruthy();
    expect(order.transactions.payments[0]!.payment_method.ticket_url).toBeTruthy();
  });

  it.each([
    ['total', (order: MercadoPagoOrder) => { order.total_amount = '50.01'; }, 'PAYMENT_AMOUNT_MISMATCH'],
    ['payment', (order: MercadoPagoOrder) => { order.transactions.payments[0]!.amount = '49.99'; }, 'PAYMENT_AMOUNT_MISMATCH'],
    ['paid', (order: MercadoPagoOrder) => { order.transactions.payments[0]!.paid_amount = '49.99'; }, 'PAYMENT_PAID_AMOUNT_MISMATCH'],
  ])('blocks a divergent %s amount', (_name, mutate, code) => {
    const order = remoteOrder();
    mutate(order);
    expect(verifyMercadoPagoOrder(order, expected)).toMatchObject({ kind: 'NEEDS_REVIEW', detailCode: code });
  });

  it('blocks missing and non-BRL currency instead of inferring it', () => {
    const missing = remoteOrder();
    delete missing.currency;
    expect(verifyMercadoPagoOrder(missing, expected)).toMatchObject({
      kind: 'NEEDS_REVIEW', detailCode: 'PAYMENT_CURRENCY_UNVERIFIED',
    });
    const usd = remoteOrder();
    usd.currency = 'USD';
    expect(verifyMercadoPagoOrder(usd, expected)).toMatchObject({
      kind: 'NEEDS_REVIEW', detailCode: 'PAYMENT_CURRENCY_MISMATCH',
    });
  });

  it.each([
    ['reference', (order: MercadoPagoOrder) => { order.external_reference = 'jp2_ffffffffffffffffffffffffffffffff'; }, 'EXTERNAL_REFERENCE_MISMATCH'],
    ['seller', (order: MercadoPagoOrder) => { order.user_id = 'another-seller'; }, 'PROVIDER_SELLER_MISMATCH'],
    ['order ID', (order: MercadoPagoOrder) => { order.id = 'order_other'; }, 'PROVIDER_ORDER_ID_MISMATCH'],
    ['payment ID', (order: MercadoPagoOrder) => { order.transactions.payments[0]!.id = 'payment_other'; }, 'PROVIDER_PAYMENT_ID_MISMATCH'],
  ])('blocks a divergent %s', (_name, mutate, code) => {
    const order = remoteOrder();
    mutate(order);
    expect(verifyMercadoPagoOrder(order, expected)).toMatchObject({ kind: 'NEEDS_REVIEW', detailCode: code });
  });

  it('blocks conflicting approval levels and missing paid amount evidence', () => {
    const conflicting = remoteOrder();
    conflicting.transactions.payments[0]!.status = 'pending';
    conflicting.transactions.payments[0]!.status_detail = 'waiting_transfer';
    expect(verifyMercadoPagoOrder(conflicting, expected).detailCode).toBe('APPROVAL_STATUS_LEVEL_MISMATCH');
    const missingPaid = remoteOrder();
    delete missingPaid.total_paid_amount;
    delete missingPaid.transactions.payments[0]!.paid_amount;
    expect(verifyMercadoPagoOrder(missingPaid, expected).detailCode).toBe('PAID_AMOUNT_UNVERIFIED');
  });

  it.each([
    ['canceled', 'CANCELLED'],
    ['expired', 'EXPIRED'],
    ['failed', 'FAILED'],
  ] as const)('maps %s only when order and transaction agree', (status, kind) => {
    const order = pendingOrder();
    order.status = status;
    order.status_detail = status === 'failed' ? 'failed' : status;
    order.transactions.payments[0]!.status = status;
    order.transactions.payments[0]!.status_detail = status === 'failed' ? 'processing_error' : status;
    expect(verifyMercadoPagoOrder(order, expected)).toMatchObject({ kind });
  });

  it.each(['canceled', 'expired', 'failed'] as const)('holds a divergent final %s combination', (status) => {
    const order = pendingOrder();
    order.status = status;
    order.status_detail = status;
    expect(verifyMercadoPagoOrder(order, expected)).toMatchObject({
      kind: 'NEEDS_REVIEW', detailCode: 'FINAL_STATUS_LEVEL_MISMATCH',
    });
  });

  it('holds reversal evidence even when a final status could otherwise release stock', () => {
    const order = pendingOrder();
    order.status = 'canceled';
    order.status_detail = 'canceled';
    order.transactions.payments[0]!.status = 'canceled';
    order.transactions.payments[0]!.status_detail = 'canceled';
    order.transactions.refunds = [{ id: 'refund-1' }];
    expect(verifyMercadoPagoOrder(order, expected)).toMatchObject({
      kind: 'NEEDS_REVIEW', detailCode: 'REFUND_OR_CHARGEBACK_REQUIRES_REVIEW',
    });
  });

  it('deduplicates identical observations and distinguishes a status change', () => {
    const first = verifyMercadoPagoOrder(remoteOrder(), expected);
    const replay = verifyMercadoPagoOrder(remoteOrder(), expected);
    expect(replay.observationHash).toBe(first.observationHash);
    expect(verifyMercadoPagoOrder(pendingOrder(), expected).observationHash).not.toBe(first.observationHash);
  });
});

describe('Mercado Pago decimal amounts', () => {
  it('converts exact centavos without floating point arithmetic', () => {
    expect(decimalToCents('0.01')).toBe(1n);
    expect(decimalToCents('50.10')).toBe(5_010n);
    expect(centsToDecimal(5_010n)).toBe('50.10');
    expect(() => decimalToCents('1.001')).toThrow();
    expect(() => decimalToCents('-1.00')).toThrow();
  });
});
