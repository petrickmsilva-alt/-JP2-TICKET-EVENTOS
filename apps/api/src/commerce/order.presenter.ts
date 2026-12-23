import { iso, safeInteger } from '../common/domain';

export interface OrderPresentationRecord {
  id: string;
  orderNumber: string;
  eventId: string;
  organizerId: string;
  buyerUserId: string;
  saleMode: string;
  isFictitious: boolean;
  status: string;
  inventoryStatus: string;
  currencyCode: string;
  totalAmount: bigint;
  couponCode?: string | null;
  campaignCode?: string | null;
  discountAmount?: bigint | null;
  expiresAt: Date;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  items?: Array<{
    id: string;
    ticketBatchId: string;
    ticketTypeName: string;
    batchName: string;
    quantity: number;
    unitPriceAmount: bigint;
    totalAmount: bigint;
  }>;
  event?: { title: string; slug: string; startsAt: Date; timezone: string } | null;
  payment?: {
    id: string;
    providerMode: string;
    isFictitious: boolean;
    status: string;
    statusDetail: string | null;
    amount: bigint;
    currencyCode: string;
    expiresAt: Date | null;
    paidAt: Date | null;
    lastVerifiedAt: Date | null;
  } | null;
}

export function presentOrder(order: OrderPresentationRecord): Record<string, unknown> {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    eventId: order.eventId,
    saleMode: order.saleMode,
    isFictitious: order.isFictitious,
    status: order.status,
    inventoryStatus: order.inventoryStatus,
    currencyCode: order.currencyCode,
    totalAmount: order.totalAmount.toString(),
    totalCents: safeInteger(order.totalAmount),
    couponCode: order.couponCode ?? null,
    campaignCode: order.campaignCode ?? null,
    discountAmountCents: safeInteger(order.discountAmount ?? 0n),
    baseAmountCents: safeInteger(order.totalAmount + (order.discountAmount ?? 0n)),
    expiresAt: iso(order.expiresAt),
    paidAt: iso(order.paidAt),
    createdAt: iso(order.createdAt),
    updatedAt: iso(order.updatedAt),
    ...(order.event ? {
      event: {
        title: order.event.title, slug: order.event.slug,
        startsAt: iso(order.event.startsAt), timezone: order.event.timezone,
      },
    } : {}),
    ...(order.items ? {
      items: order.items.map((item) => ({
        id: item.id,
        ticketBatchId: item.ticketBatchId,
        ticketTypeName: item.ticketTypeName,
        batchName: item.batchName,
        quantity: item.quantity,
        unitPriceCents: safeInteger(item.unitPriceAmount),
        totalCents: safeInteger(item.totalAmount),
      })),
    } : {}),
    ...(order.payment !== undefined ? {
      payment: order.payment ? {
        id: order.payment.id,
        mode: order.payment.isFictitious ? 'FICTITIOUS' : order.payment.providerMode,
        isFictitious: order.payment.isFictitious,
        status: order.payment.status,
        statusDetail: order.payment.statusDetail,
        amount: order.payment.amount.toString(),
        amountCents: safeInteger(order.payment.amount),
        currencyCode: order.payment.currencyCode,
        expiresAt: iso(order.payment.expiresAt),
        paidAt: iso(order.payment.paidAt),
        lastVerifiedAt: iso(order.payment.lastVerifiedAt),
      } : null,
    } : {}),
  };
}
