import { z } from 'zod';
import { marketingCampaignCodeSchema } from './marketing';

export const registerBuyerSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(12).max(128),
}).strict();

export const createOrderSchema = z.object({
  eventId: z.string().uuid(),
  items: z.array(z.object({
    ticketBatchId: z.string().uuid(),
    quantity: z.number().int().min(1).max(10),
  }).strict()).min(1).max(20),
  couponCode: z.string().trim().toUpperCase().max(64).optional(),
  campaignCode: marketingCampaignCodeSchema.optional(),
}).strict().refine((value) => new Set(value.items.map((item) => item.ticketBatchId)).size === value.items.length, {
  message: 'Each ticket batch may appear only once', path: ['items'],
});

export const orderListQuerySchema = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();

export const checkinCredentialSchema = z.object({
  credential: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
}).strict();

export type RegisterBuyerInput = z.infer<typeof registerBuyerSchema>;
export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type OrderListQuery = z.infer<typeof orderListQuerySchema>;
export type CheckinCredentialInput = z.infer<typeof checkinCredentialSchema>;

/** JSON response contracts shared by the API presenters and the web client. */
export interface CommerceCatalog {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  ageRating: string | null;
  startsAt: string;
  endsAt: string | null;
  salesStartsAt: string;
  salesEndsAt: string | null;
  timezone: string;
  currencyCode: string;
  isFictitious: boolean;
  onSale: boolean;
  category: { code: string; name: string };
  venue: { name: string; city: string; state: string; countryCode: string; timezone: string };
  sectors: Array<{
    id: string;
    name: string;
    description: string | null;
    sortOrder: number;
    availableQuantity: number;
    ticketTypes: Array<{
      id: string;
      name: string;
      description: string | null;
      minQuantityPerOrder: number;
      maxQuantityPerOrder: number | null;
      batches: Array<{
        id: string;
        name: string;
        priceCents: number;
        currencyCode: string;
        salesStartsAt: string;
        salesEndsAt: string | null;
        onSale: boolean;
        availableQuantity: number;
      }>;
    }>;
  }>;
}

export interface CommercePayment {
  id: string;
  mode: string;
  isFictitious: boolean;
  status: string;
  statusDetail: string | null;
  amount: string;
  amountCents: number;
  currencyCode: string;
  expiresAt: string | null;
  paidAt: string | null;
  lastVerifiedAt: string | null;
}

export interface CommerceOrder {
  id: string;
  orderNumber: string;
  eventId: string;
  saleMode: 'OWN_EVENT';
  isFictitious: boolean;
  status: string;
  inventoryStatus: string;
  currencyCode: 'BRL';
  totalAmount: string;
  totalCents: number;
  couponCode: string | null;
  campaignCode: string | null;
  discountAmountCents: number;
  baseAmountCents: number;
  expiresAt: string;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
  event?: { title: string; slug: string; startsAt: string; timezone: string };
  items?: Array<{
    id: string;
    ticketBatchId: string;
    ticketTypeName: string;
    batchName: string;
    quantity: number;
    unitPriceCents: number;
    totalCents: number;
  }>;
  payment?: CommercePayment | null;
}

export interface CommerceTicket {
  id: string;
  orderId: string;
  eventId: string;
  status: string;
  ticketSequence: number;
  issuedAt: string;
  usedAt: string | null;
  event: { title: string; slug: string; startsAt: string; timezone: string };
  sector: string;
  ticketType: string;
  batch: string;
}

export interface CommerceTicketCredential extends CommerceTicket {
  credential: string;
  qrPayload: string;
  qrCodeDataUrl?: string;
  privacy: string;
}

export interface CommercePix {
  id?: string;
  status: string;
  mode: string;
  qrCode?: string | null;
  qrCodeBase64?: string | null;
  ticketUrl?: string | null;
  expiresAt?: string | null;
  confirmation: string;
}
