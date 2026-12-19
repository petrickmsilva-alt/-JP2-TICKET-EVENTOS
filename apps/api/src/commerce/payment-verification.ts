import { createHash } from 'node:crypto';
import { decimalToCents, type MercadoPagoOrder, type MercadoPagoPayment } from './mercado-pago.types';

export type VerificationKind = 'APPROVED' | 'PENDING' | 'FAILED' | 'CANCELLED' | 'EXPIRED' | 'NEEDS_REVIEW';

export interface VerificationExpected {
  externalReference: string;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  amount: bigint;
  currencyCode: string;
  sellerId: string;
}

export interface PaymentVerification {
  kind: VerificationKind;
  detailCode: string;
  providerOrderId: string;
  providerPaymentId: string | null;
  providerAmount: bigint | null;
  providerCurrencyCode: string | null;
  providerStatus: string;
  providerStatusDetail: string;
  observationHash: string;
}

export function providerCurrency(order: MercadoPagoOrder, payment?: MercadoPagoPayment): string | null {
  return order.currency ?? order.currency_code ?? payment?.currency ?? payment?.currency_code ?? null;
}

export function verifyMercadoPagoOrder(
  remote: MercadoPagoOrder,
  expected: VerificationExpected,
): PaymentVerification {
  const pix = remote.transactions.payments.length === 1 ? remote.transactions.payments[0] : undefined;
  const currency = providerCurrency(remote, pix);
  let providerAmount: bigint | null = null;
  try { if (pix) providerAmount = decimalToCents(pix.amount); } catch { /* review below */ }
  const base = {
    providerOrderId: remote.id,
    providerPaymentId: pix?.id ?? null,
    providerAmount,
    providerCurrencyCode: currency,
    providerStatus: remote.status,
    providerStatusDetail: `${remote.status_detail}/${pix?.status_detail ?? 'PAYMENT_MISSING'}`.slice(0, 240),
    observationHash: observationHash(remote, currency),
  };
  const review = (detailCode: string): PaymentVerification => ({ ...base, kind: 'NEEDS_REVIEW', detailCode });
  const result = (kind: VerificationKind, detailCode: string): PaymentVerification => ({ ...base, kind, detailCode });

  if (remote.external_reference !== expected.externalReference) return review('EXTERNAL_REFERENCE_MISMATCH');
  if (expected.providerOrderId && remote.id !== expected.providerOrderId) return review('PROVIDER_ORDER_ID_MISMATCH');
  if (String(remote.user_id ?? '') !== expected.sellerId) return review('PROVIDER_SELLER_MISMATCH');
  if (expected.currencyCode !== 'BRL') return review('LOCAL_CURRENCY_UNSUPPORTED');
  if (!pix || remote.transactions.payments.length !== 1) return review('PIX_PAYMENT_COUNT_MISMATCH');
  if (expected.providerPaymentId && pix.id !== expected.providerPaymentId) return review('PROVIDER_PAYMENT_ID_MISMATCH');
  if (pix.payment_method.id !== 'pix' || pix.payment_method.type !== 'bank_transfer') return review('PAYMENT_METHOD_MISMATCH');
  if (providerAmount === null) return review('PROVIDER_AMOUNT_INVALID');

  let orderAmount: bigint;
  let totalPaid: bigint | null = null;
  let paidAmount: bigint | null = null;
  try {
    orderAmount = decimalToCents(remote.total_amount);
    if (remote.total_paid_amount !== undefined) totalPaid = decimalToCents(remote.total_paid_amount);
    if (pix.paid_amount !== undefined) paidAmount = decimalToCents(pix.paid_amount);
  } catch {
    return review('PROVIDER_AMOUNT_INVALID');
  }
  if (orderAmount !== expected.amount || providerAmount !== expected.amount) return review('PAYMENT_AMOUNT_MISMATCH');
  if (currency !== 'BRL') return review(currency === null ? 'PAYMENT_CURRENCY_UNVERIFIED' : 'PAYMENT_CURRENCY_MISMATCH');
  if ((totalPaid !== null && totalPaid !== 0n && totalPaid !== expected.amount)
    || (paidAmount !== null && paidAmount !== 0n && paidAmount !== expected.amount)) {
    return review('PAYMENT_PAID_AMOUNT_MISMATCH');
  }
  const reversalStatus = new Set(['refunded', 'charged_back', 'partially_refunded', 'reimbursed']);
  if ((remote.transactions.refunds?.length ?? 0) > 0 || (remote.transactions.chargebacks?.length ?? 0) > 0
    || reversalStatus.has(remote.status) || reversalStatus.has(remote.status_detail)
    || reversalStatus.has(pix.status) || reversalStatus.has(pix.status_detail)) {
    return review('REFUND_OR_CHARGEBACK_REQUIRES_REVIEW');
  }

  const orderApproved = remote.status === 'processed' && remote.status_detail === 'accredited';
  const pixApproved = pix.status === 'processed' && pix.status_detail === 'accredited';
  if (orderApproved || pixApproved) {
    if (!orderApproved || !pixApproved) return review('APPROVAL_STATUS_LEVEL_MISMATCH');
    // Both documented paid amounts must be present and exact before issuance.
    if (totalPaid !== expected.amount || paidAmount !== expected.amount) return review('PAID_AMOUNT_UNVERIFIED');
    return result('APPROVED', 'VERIFIED_PROCESSED_ACCREDITED');
  }
  if ((totalPaid !== null && totalPaid > 0n) || (paidAmount !== null && paidAmount > 0n)) {
    return review('PAID_AMOUNT_WITH_NON_APPROVED_STATUS');
  }
  const finalStatuses = new Set(['canceled', 'expired', 'failed', 'refunded', 'charged_back']);
  const orderFinal = finalStatuses.has(remote.status);
  const pixFinal = finalStatuses.has(pix.status);
  if (orderFinal || pixFinal) {
    if (orderFinal !== pixFinal || remote.status !== pix.status) {
      return review('FINAL_STATUS_LEVEL_MISMATCH');
    }
    if (remote.status === 'canceled' && remote.status_detail === 'canceled' && pix.status_detail === 'canceled') {
      return result('CANCELLED', 'PROVIDER_CANCELED_VERIFIED');
    }
    if (remote.status === 'expired' && remote.status_detail === 'expired' && pix.status_detail === 'expired') {
      return result('EXPIRED', 'PROVIDER_EXPIRED_VERIFIED');
    }
    if (remote.status === 'failed') return result('FAILED', 'PROVIDER_FAILED_VERIFIED');
    return review('PROVIDER_FINAL_STATUS_COMBINATION_UNSUPPORTED');
  }

  const pendingOrder = ['created', 'action_required', 'processing'].includes(remote.status);
  const pendingPix = ['created', 'action_required', 'pending', 'waiting_transfer', 'processing', 'in_process'].includes(pix.status);
  if (pendingOrder && pendingPix) return result('PENDING', 'PROVIDER_PENDING_VERIFIED');
  return review('PROVIDER_STATUS_COMBINATION_UNSUPPORTED');
}

function observationHash(remote: MercadoPagoOrder, currency: string | null): string {
  const pix = remote.transactions.payments.length === 1 ? remote.transactions.payments[0] : undefined;
  return createHash('sha256').update(JSON.stringify({
    id: remote.id,
    externalReference: remote.external_reference,
    sellerId: String(remote.user_id ?? ''),
    totalAmount: remote.total_amount,
    totalPaidAmount: remote.total_paid_amount ?? null,
    currency,
    status: remote.status,
    statusDetail: remote.status_detail,
    refunds: remote.transactions.refunds?.length ?? 0,
    chargebacks: remote.transactions.chargebacks?.length ?? 0,
    payment: pix ? {
      id: pix.id,
      amount: pix.amount,
      paidAmount: pix.paid_amount ?? null,
      status: pix.status,
      statusDetail: pix.status_detail,
      method: pix.payment_method.id,
      type: pix.payment_method.type,
    } : null,
  })).digest('hex');
}
