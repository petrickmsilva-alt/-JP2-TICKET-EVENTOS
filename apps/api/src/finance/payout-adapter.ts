import type { PayoutPresentation } from '@jp2/contracts';

export function payoutPresenter(row: {
  id: string; organizerId: string; requestedBy: string; decidedBy: string | null;
  amount: bigint; currencyCode: string; status: string; reason: string;
  providerPayoutId: string | null; correlationId: string; version: number;
  createdAt: Date; updatedAt: Date; providerFailureReason?: string | null;
}): PayoutPresentation {
  return {
    id: row.id,
    organizerId: row.organizerId,
    requestedBy: row.requestedBy,
    decidedBy: row.decidedBy,
    amountCents: Number(row.amount),
    currencyCode: row.currencyCode,
    status: row.status,
    reason: row.reason,
    providerPayoutId: row.providerPayoutId,
    correlationId: row.correlationId,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    providerFailureReason: row.providerFailureReason ?? null,
  };
}
