import { randomUUID } from 'node:crypto';
import { argon2id, hash } from 'argon2';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, inject } from 'vitest';
import { createDatabaseClient, FieldCrypto, type PrismaClient } from '@jp2/database';
import { totp } from '../dist/identity/totp';
import { createTestApplication } from './app';
import { resetRateLimitBuckets } from './rate-limit-reset';
import { HttpClient } from './http-client';
import { startMercadoPagoMock, type MercadoPagoMock } from './mercado-pago-mock';

const encryptionKey = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
const buyerPassword = 'JP2-Buyer-Test-2026!';
const envKeys = [
  'MERCADO_PAGO_ACCESS_TOKEN', 'MERCADO_PAGO_SELLER_ID', 'MERCADO_PAGO_WEBHOOK_SECRET',
  'MERCADO_PAGO_LIVE_MODE', 'MERCADO_PAGO_API_URL', 'JP2K_PLATFORM_ORGANIZER_ID',
  'TICKET_CREDENTIAL_ENCRYPTION_KEY', 'PAYMENT_RECONCILIATION_INTERVAL_MS',
  'ENABLE_REAL_SALES', 'REAL_WORKFLOW_APPROVED', 'HOMOLOGACAO_MODE',
  'BUYER_EVENT_MAX_QUANTITY',
] as const;
const savedEnv = new Map<string, string | undefined>();

let app: INestApplication;
let admin: PrismaClient;
let baseUrl: string;
let mock: MercadoPagoMock;

beforeAll(async () => {
  for (const key of envKeys) savedEnv.set(key, process.env[key]);
  mock = await startMercadoPagoMock();
  process.env.MERCADO_PAGO_ACCESS_TOKEN = 'test-access-token';
  process.env.MERCADO_PAGO_SELLER_ID = 'seller-1';
  process.env.MERCADO_PAGO_WEBHOOK_SECRET = 'finance-e2e-secret-with-entropy';
  process.env.MERCADO_PAGO_LIVE_MODE = 'false';
  process.env.MERCADO_PAGO_API_URL = mock.url;
  process.env.TICKET_CREDENTIAL_ENCRYPTION_KEY = encryptionKey;
  process.env.PAYMENT_RECONCILIATION_INTERVAL_MS = '0';
  process.env.ENABLE_REAL_SALES = 'false';
  process.env.REAL_WORKFLOW_APPROVED = 'false';
  process.env.HOMOLOGACAO_MODE = 'false';
  // Per-event per-buyer quantity cap: 3.
  process.env.BUYER_EVENT_MAX_QUANTITY = '3';
  const env = inject('databaseEnv');
  admin = createDatabaseClient(env.adminUrl);
  const testApp = await createTestApplication(env.runtimeUrl);
  app = testApp.app; baseUrl = testApp.baseUrl;
});

afterAll(async () => {
  await app?.close();
  await admin?.$disconnect();
  await mock?.close();
  for (const key of envKeys) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

let buyerSequence = 0;
/**
 * Creates a synthetic buyer directly in the database. HTTP registration is not
 * used here on purpose: the e2e suite exceeds the per-IP registration rate
 * budget (10/h) and the finance suite is not about buyer registration — it
 * proves finance behavior on real orders.
 */
async function registerBuyer(email: string): Promise<HttpClient> {
  buyerSequence += 1;
  const passwordDigest = await hash(buyerPassword, { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  const buyerRole = await admin.role.findUniqueOrThrow({ where: { code: 'buyer_global' } });
  const buyer = await admin.user.create({ data: {
    emailNormalized: email.toLowerCase(), email, fullName: `Finance E2E Buyer ${buyerSequence}`,
    passwordHash: passwordDigest, status: 'ACTIVE',
  } });
  await admin.userRole.create({ data: { userId: buyer.id, roleId: buyerRole.id, organizerId: null, grantedBy: null } });
  const client = new HttpClient(baseUrl);
  const login = await client.request('POST', '/auth/login', { email, password: buyerPassword });
  expect(login.status).toBe(200);
  return client;
}

async function enroll(client: HttpClient): Promise<void> {
  const enrollment = await client.mutation('POST', '/auth/mfa/enroll');
  expect(enrollment.status).toBe(201);
  const secret = new URL(enrollment.body.provisioningUri).searchParams.get('secret')!;
  const confirmed = await client.mutation('POST', '/auth/mfa/confirm', { code: totp(secret) });
  expect(confirmed.status).toBe(201);
}

async function createFixture(totalQuantity: number) {
  const suffix = randomUUID().slice(0, 8);
  const now = new Date();
  const operator = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'operator@jp2.local' } });
  const approver = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'approver@jp2.local' } });
  const staff = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'organizer-a@jp2.local' } });
  const category = await admin.eventCategory.findUniqueOrThrow({ where: { code: 'GENERAL' } });
  const crypto = new FieldCrypto(encryptionKey);
  const taxId = `DISPOSABLE-FINANCE-${suffix}`;
  const organizer = await admin.organizer.create({ data: {
    legalName: 'Masterplay Disposable Finance Test Ltda.', tradeName: 'Finance Disposable Test',
    taxIdEncrypted: crypto.encrypt(taxId), taxIdHash: crypto.hash(taxId), status: 'APPROVED',
    primaryContactUserId: staff.id, validationNotes: 'Disposable synthetic finance fixture',
    validatedBy: approver.id, validatedAt: now, approvedBy: approver.id, approvedAt: now,
    createdBy: operator.id, isFictitious: false,
  } });
  const venue = await admin.venue.create({ data: {
    organizerId: organizer.id, name: 'Finance test venue', addressSnapshot: { synthetic: true },
    city: 'Goiânia', state: 'GO', countryCode: 'BR', capacityTotal: totalQuantity,
    timezone: 'America/Sao_Paulo', createdBy: operator.id,
  } });
  const event = await admin.event.create({ data: {
    organizerId: organizer.id, categoryId: category.id, venueId: venue.id,
    currencyCode: 'BRL', title: `Finance Disposable Test ${suffix}`, slug: `finance-test-${suffix}`,
    description: 'Synthetic finance fixture; no real sale',
    startsAt: new Date(now.getTime() + 30 * 86_400_000),
    endsAt: new Date(now.getTime() + 30 * 86_400_000 + 3 * 3_600_000),
    salesStartsAt: new Date(now.getTime() - 3_600_000),
    salesEndsAt: new Date(now.getTime() + 29 * 86_400_000),
    timezone: 'America/Sao_Paulo', status: 'PUBLISHED', revision: 1, approvedRevision: 1,
    createdBy: operator.id, lastModifiedBy: operator.id,
    approvedBy: approver.id, approvedAt: now, publishedBy: approver.id, publishedAt: now,
    isFictitious: false,
  } });
  const sector = await admin.sector.create({ data: {
    eventId: event.id, organizerId: organizer.id, name: 'Geral', description: 'Finance sector',
    sortOrder: 0, status: 'ACTIVE',
  } });
  await admin.sectorInventory.create({ data: {
    sectorId: sector.id, eventId: event.id, organizerId: organizer.id, capacity: totalQuantity,
  } });
  const type = await admin.ticketType.create({ data: {
    eventId: event.id, organizerId: organizer.id, sectorId: sector.id,
    name: 'Inteira', description: 'Finance ticket type', basePriceAmount: 5_000n,
    status: 'ACTIVE', minQuantityPerOrder: 1, maxQuantityPerOrder: null, transferable: false,
  } });
  const batch = await admin.ticketBatch.create({ data: {
    ticketTypeId: type.id, eventId: event.id, organizerId: organizer.id, sectorId: sector.id,
    name: 'Finance lote', priceAmount: 5_000n, currencyCode: 'BRL',
    salesStartsAt: new Date(now.getTime() - 3_600_000),
    salesEndsAt: new Date(now.getTime() + 29 * 86_400_000), status: 'ACTIVE',
  } });
  await admin.ticketInventory.create({ data: {
    ticketBatchId: batch.id, eventId: event.id, organizerId: organizer.id,
    sectorId: sector.id, totalQuantity,
  } });
  return { eventId: event.id, slug: event.slug, batchId: batch.id, sectorId: sector.id, organizerId: organizer.id };
}

describe('finance core', () => {
  let fixture: Awaited<ReturnType<typeof createFixture>>;
  let mgmt: HttpClient;

  afterAll(async () => {
    // Restore the finance master's MFA state so other suites (documents) see a
    // clean slate.
    const master = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'docs-master@jp2.local' } });
    const now = new Date();
    await admin.user.update({ where: { id: master.id }, data: { mfaEnabled: false } });
    await admin.mfaEnrollment.updateMany({
      where: { userId: master.id, status: 'ACTIVE', revokedAt: null }, data: { status: 'REVOKED', revokedAt: now },
    });
  });

  beforeEach(async () => {
    await resetRateLimitBuckets(admin);
    if (!fixture) {
      fixture = await createFixture(8);
      process.env.JP2K_PLATFORM_ORGANIZER_ID = fixture.organizerId;
    }
    // Restore a clean MFA state for the finance master before enrolling: other
    // suites (documents) may have left docs-master with an ACTIVE enrollment.
    const financeMaster = await admin.user.findUniqueOrThrow({
      where: { emailNormalized: 'docs-master@jp2.local' },
    });
    const now = new Date();
    await admin.user.update({ where: { id: financeMaster.id }, data: { mfaEnabled: false } });
    await admin.mfaEnrollment.updateMany({
      where: { userId: financeMaster.id, status: 'ACTIVE', revokedAt: null }, data: { status: 'REVOKED', revokedAt: now },
    });
    mgmt = new HttpClient(baseUrl);
    const login = await mgmt.request('POST', '/auth/login', { email: 'docs-master@jp2.local', password: 'JP2-Docs-Master-Dev-2026!' });
    expect(login.status).toBe(200);
    await enroll(mgmt);
  });


  it('confirms a payment, records the ledger and refuses ledger edits', async () => {
    const suffix = randomUUID().slice(0, 8);
    const buyer = await registerBuyer(`finance-ledger-${suffix}@example.test`);
    const input = { eventId: fixture.eventId, items: [{ ticketBatchId: fixture.batchId, quantity: 1 }] };
    const created = await buyer.mutation('POST', '/orders', input, `checkout-${randomUUID()}`);
    expect(created.status).toBe(201);
    const orderId = created.body.order.id;
    const providerOrderId = created.body.payment.id ? (await admin.payment.findUniqueOrThrow({ where: { orderId } })).providerOrderId : null;
    expect(providerOrderId).toBeTruthy();

    mock.setBehavior(providerOrderId!, 'approved');
    const refreshed = await buyer.mutation('POST', `/orders/${orderId}/refresh`);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.order.status).toBe('PAID');

    const summary = await mgmt.request('GET', '/finance/summary');
    expect(summary.status).toBe(200);
    expect(summary.body).toHaveProperty('grossCents');
    expect(summary.body).toHaveProperty('netRevenueCents');
    expect(summary.body).toHaveProperty('refunds');

    const entries = await mgmt.request('GET', `/finance/ledger?orderId=${orderId}`);
    expect(entries.status).toBe(200);
    expect(entries.body.items).toHaveLength(4);
    const kinds = entries.body.items.map((item: { kind: string }) => item.kind).sort();
    expect(kinds).toEqual(['GROSS_SALE', 'NET_REVENUE', 'PLATFORM_FEE', 'PSP_FEE']);
    const gross = entries.body.items.find((item: { kind: string }) => item.kind === 'GROSS_SALE');
    const net = entries.body.items.find((item: { kind: string }) => item.kind === 'NET_REVENUE');
    expect(gross.amount).toBe('5000');
    expect(net.amount).toBe('5000');

    const detail = await mgmt.request('GET', `/finance/ledger/${entries.body.items[0].id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.id).toBe(entries.body.items[0].id);

    // The ledger is append-only: UPDATE is refused at the database level.
    const entry = await admin.ledgerEntry.findFirstOrThrow({ where: { orderId } });
    await expect(admin.ledgerEntry.update({ where: { id: entry.id }, data: { amount: 1n } }))
      .rejects.toThrow(/append-only/u);
  }, 120_000);

  it('performs the refund flow end to end with segregation of duties', async () => {
    const suffix = randomUUID().slice(0, 8);
    const buyer = await registerBuyer(`finance-refund-${suffix}@example.test`);
    const input = { eventId: fixture.eventId, items: [{ ticketBatchId: fixture.batchId, quantity: 1 }] };
    const created = await buyer.mutation('POST', '/orders', input, `checkout-${randomUUID()}`);
    expect(created.status).toBe(201);
    const orderId = created.body.order.id;
    const providerOrderId = (await admin.payment.findUniqueOrThrow({ where: { orderId } })).providerOrderId!;

    mock.setBehavior(providerOrderId, 'approved');
    const refreshed = await buyer.mutation('POST', `/orders/${orderId}/refresh`);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.order.status).toBe('PAID');

    const ticketsBefore = await admin.ticket.findMany({ where: { orderId } });
    expect(ticketsBefore.length).toBe(1);

    // Buyer requests a full refund.
    const refundKey = `refund-${randomUUID()}`;
    const request = await buyer.mutation('POST', '/finance/refunds', {
      orderId, amountCents: 5000, reason: 'Pedido não entregue',
    }, refundKey);
    expect(request.status).toBe(201);
    expect(request.body.status).toBe('REQUESTED');
    const refundId = request.body.id;

    // Duplicate request with the same idempotency key returns the same refund.
    const replay = await buyer.mutation('POST', '/finance/refunds', {
      orderId, amountCents: 5000, reason: 'Pedido não entregue',
    }, refundKey);
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(refundId);
    expect(await admin.refund.count({ where: { orderId } })).toBe(1);

    // The buyer cannot approve their own refund request.
    const selfApprove = await buyer.mutation('POST', `/finance/refunds/${refundId}/decision`, { decision: 'APPROVE' }, `decide-${randomUUID()}`);
    expect(selfApprove.status).toBe(403);
    expect(selfApprove.body.code).toBe('PERMISSION_DENIED');

    // The master approves; the refund completes and the tickets are invalidated.
    const decideKey = `decide-${randomUUID()}`;
    const decided = await mgmt.mutation('POST', `/finance/refunds/${refundId}/decision`, { decision: 'APPROVE' }, decideKey);
    expect(decided.status).toBe(200);
    expect(decided.body.status).toBe('COMPLETED');
    const refunds = await mgmt.request('GET', '/finance/refunds?status=COMPLETED');
    expect(refunds.status).toBe(200);
    const ownRefund = refunds.body.items.find((refund: { id: string }) => refund.id === refundId);
    expect(ownRefund).toBeTruthy();
    const ticketsAfter = await admin.ticket.findMany({ where: { orderId } });
    expect(ticketsAfter.every((ticket) => ticket.status === 'CANCELLED')).toBe(true);
    const adjustment = await admin.ledgerEntry.findFirstOrThrow({
      where: { orderId, kind: 'REFUND_ADJUSTMENT' },
    });
    expect(adjustment.amount).toBe(5000n);

    // Replay of the same decision with the same key is idempotent.
    const replayDecision = await mgmt.mutation('POST', `/finance/refunds/${refundId}/decision`, { decision: 'APPROVE' }, decideKey);
    expect(replayDecision.status).toBe(200);
    expect(replayDecision.body.status).toBe('COMPLETED');
    // A fresh key on an already decided refund is refused.
    const redecide = await mgmt.mutation('POST', `/finance/refunds/${refundId}/decision`, { decision: 'APPROVE' }, `decide-${randomUUID()}`);
    expect(redecide.status).toBe(409);
    expect(redecide.body.code).toBe('REFUND_NOT_REQUESTED');
    expect(await admin.ledgerEntry.count({ where: { orderId, kind: 'REFUND_ADJUSTMENT' } })).toBe(1);

    // A second refund attempt with the same order is still allowed only for the remaining balance,
    // which is zero: it is refused.
    const exhausted = await buyer.mutation('POST', '/finance/refunds', {
      orderId, amountCents: 1, reason: 'Saldo deve estar esgotado',
    }, `refund-${randomUUID()}`);
    expect(exhausted.status).toBe(409);
    expect(exhausted.body.code).toBe('REFUND_AMOUNT_EXCEEDS_REMAINING');
  }, 180_000);

  it('enforces the per-event buyer quantity limit at checkout', async () => {
    const suffix = randomUUID().slice(0, 8);
    const buyer = await registerBuyer(`finance-limit-${suffix}@example.test`);
    // Limit is 3 for this file.
    const first = await buyer.mutation('POST', '/orders', {
      eventId: fixture.eventId, items: [{ ticketBatchId: fixture.batchId, quantity: 2 }],
    }, `checkout-${randomUUID()}`);
    expect(first.status).toBe(201);
    const second = await buyer.mutation('POST', '/orders', {
      eventId: fixture.eventId, items: [{ ticketBatchId: fixture.batchId, quantity: 2 }],
    }, `checkout-${randomUUID()}`);
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('BUYER_LIMIT_EXCEEDED');

    // A different buyer is not affected by this buyer's usage.
    const other = await registerBuyer(`finance-other-${suffix}@example.test`);
    const otherOrder = await other.mutation('POST', '/orders', {
      eventId: fixture.eventId, items: [{ ticketBatchId: fixture.batchId, quantity: 2 }],
    }, `checkout-${randomUUID()}`);
    expect(otherOrder.status).toBe(201);
  }, 120_000);
});
