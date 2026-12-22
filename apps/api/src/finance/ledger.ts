import type { Prisma } from '@jp2/database';
import { financeFees } from './finance.config';

export interface PaymentConfirmationEntry {
  orderId: string;
  eventId: string;
  organizerId: string;
  totalAmount: bigint;
  currencyCode: string;
  correlationId: string;
}

export const LEDGER_KINDS = [
  'GROSS_SALE', 'PLATFORM_FEE', 'PSP_FEE', 'NET_REVENUE',
  'REFUND_ADJUSTMENT', 'CHARGEBACK', 'ADJUSTMENT',
] as const;

/**
 * Records the four immutable entries for one confirmed payment, exactly once.
 * Anything already present is left untouched (idempotent replay).
 */
export async function recordPaymentConfirmation(
  tx: Prisma.TransactionClient,
  input: PaymentConfirmationEntry,
): Promise<void> {
  const { platformFeeBps, pspFeeBps } = financeFees();
  const gross = input.totalAmount;
  const platform = (gross * BigInt(platformFeeBps)) / 10_000n;
  const psp = (gross * BigInt(pspFeeBps)) / 10_000n;
  const net = gross - platform - psp;
  const entries: Array<[string, bigint]> = [
    ['GROSS_SALE', gross],
    ['PLATFORM_FEE', platform],
    ['PSP_FEE', psp],
    ['NET_REVENUE', net],
  ];
  for (const [kind, amount] of entries) {
    await tx.$executeRaw`
      INSERT INTO "ledger_entries" ("id", "organizer_id", "order_id", "event_id", "kind", "amount", "currency_code", "correlation_id")
      VALUES (
        gen_random_uuid(), ${input.organizerId}::uuid, ${input.orderId}::uuid, ${input.eventId}::uuid,
        ${kind}, ${amount}, ${input.currencyCode}, ${input.correlationId}::uuid
      )
      ON CONFLICT ("order_id", "kind", "correlation_id") WHERE "order_id" IS NOT NULL DO NOTHING`;
  }
}

/** Records the compensating entry for an approved refund. Idempotent per refund correlation. */
export async function recordRefundAdjustment(
  tx: Prisma.TransactionClient,
  input: { orderId: string; eventId: string; organizerId: string; amount: bigint; currencyCode: string; correlationId: string },
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "ledger_entries" ("id", "organizer_id", "order_id", "event_id", "kind", "amount", "currency_code", "correlation_id")
    VALUES (
      gen_random_uuid(), ${input.organizerId}::uuid, ${input.orderId}::uuid, ${input.eventId}::uuid,
      'REFUND_ADJUSTMENT', ${input.amount}, ${input.currencyCode}, ${input.correlationId}::uuid
    )
    ON CONFLICT ("order_id", "kind", "correlation_id") WHERE "order_id" IS NOT NULL DO NOTHING`;
}
