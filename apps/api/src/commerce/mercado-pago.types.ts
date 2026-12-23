import { z } from 'zod';

const decimal = z.string().max(18).regex(/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/u);
const providerId = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/u);

export const mercadoPagoPaymentSchema = z.object({
  id: providerId,
  amount: decimal,
  paid_amount: decimal.optional(),
  status: z.string().trim().min(1).max(80),
  status_detail: z.string().trim().min(1).max(120),
  currency: z.string().trim().length(3).optional(),
  currency_code: z.string().trim().length(3).optional(),
  date_of_expiration: z.string().datetime({ offset: true }).optional(),
  payment_method: z.object({
    id: z.string().trim().min(1).max(80),
    type: z.string().trim().min(1).max(80),
    qr_code: z.string().min(16).max(8_192).optional(),
    qr_code_base64: z.string().max(2_000_000).optional(),
    ticket_url: z.string().url().max(4_096).optional(),
  }).passthrough(),
}).passthrough();

export const mercadoPagoOrderSchema = z.object({
  id: providerId,
  type: z.literal('online'),
  processing_mode: z.literal('automatic'),
  external_reference: z.string().trim().min(1).max(64),
  total_amount: decimal,
  total_paid_amount: decimal.optional(),
  status: z.string().trim().min(1).max(80),
  status_detail: z.string().trim().min(1).max(120),
  country_code: z.string().trim().length(3).optional(),
  currency: z.string().trim().length(3).optional(),
  currency_code: z.string().trim().length(3).optional(),
  user_id: z.union([z.string(), z.number()]).optional(),
  live_mode: z.boolean().optional(),
  created_date: z.string().datetime({ offset: true }).optional(),
  transactions: z.object({
    payments: z.array(mercadoPagoPaymentSchema).min(1).max(20),
    refunds: z.array(z.unknown()).max(100).optional(),
    chargebacks: z.array(z.unknown()).max(100).optional(),
  }).passthrough(),
}).passthrough();

export const mercadoPagoSearchSchema = z.object({
  data: z.array(mercadoPagoOrderSchema).max(100),
}).passthrough();

export const mercadoPagoNotificationSchema = z.object({
  id: z.union([z.string(), z.number()]),
  type: z.literal('order'),
  action: z.string().trim().min(1).max(120),
  api_version: z.literal('v1').optional(),
  live_mode: z.boolean(),
  user_id: z.union([z.string(), z.number()]).optional(),
  data: z.object({ id: providerId }).passthrough(),
}).passthrough();

export type MercadoPagoPayment = z.infer<typeof mercadoPagoPaymentSchema>;
export type MercadoPagoOrder = z.infer<typeof mercadoPagoOrderSchema>;
export type MercadoPagoNotification = z.infer<typeof mercadoPagoNotificationSchema>;

export function centsToDecimal(value: bigint): string {
  if (value < 0n) throw new Error('Negative monetary values are not supported');
  const whole = value / 100n;
  const fraction = String(value % 100n).padStart(2, '0');
  return `${whole}.${fraction}`;
}

export function decimalToCents(value: string): bigint {
  if (!decimal.safeParse(value).success) throw new Error('Invalid Mercado Pago decimal amount');
  const parts = value.split('.');
  const whole = parts[0]!;
  const fraction = parts[1] ?? '';
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Mercado Pago amount exceeds the safe API range');
  return cents;
}
