import { iso, safeInteger } from '../common/domain';

export interface LedgerEntryPresentation {
  id: string;
  orderId: string | null;
  eventId: string | null;
  kind: string;
  amount: bigint;
  currencyCode: string;
  correlationId: string;
  createdAt: Date;
}

export interface RefundPresentation {
  id: string;
  orderId: string;
  organizerId: string | null;
  paymentId: string | null;
  requestedBy: string;
  decidedBy: string | null;
  amount: bigint;
  currencyCode: string;
  reason: string;
  status: string;
  correlationId: string;
  decidedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export function presentLedgerEntry(entry: LedgerEntryPresentation): Record<string, unknown> {
  return {
    id: entry.id,
    orderId: entry.orderId,
    eventId: entry.eventId,
    kind: entry.kind,
    amount: entry.amount.toString(),
    amountCents: safeInteger(entry.amount),
    currencyCode: entry.currencyCode,
    correlationId: entry.correlationId,
    createdAt: iso(entry.createdAt),
  };
}

export function presentRefund(refund: RefundPresentation): Record<string, unknown> {
  return {
    id: refund.id,
    orderId: refund.orderId,
    organizerId: refund.organizerId,
    paymentId: refund.paymentId,
    requestedBy: refund.requestedBy,
    decidedBy: refund.decidedBy,
    amount: refund.amount.toString(),
    amountCents: safeInteger(refund.amount),
    currencyCode: refund.currencyCode,
    reason: refund.reason,
    status: refund.status,
    correlationId: refund.correlationId,
    decidedAt: iso(refund.decidedAt),
    version: refund.version,
    createdAt: iso(refund.createdAt),
    updatedAt: iso(refund.updatedAt),
  };
}
