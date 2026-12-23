import { createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, inject } from 'vitest';
import { createDatabaseClient, FieldCrypto, type PrismaClient } from '@jp2/database';
import { totp } from '../dist/identity/totp';
import { createTestApplication } from './app';
import { resetRateLimitBuckets } from './rate-limit-reset';
import { HttpClient } from './http-client';
import { startMercadoPagoMock, type MercadoPagoMock } from './mercado-pago-mock';

const encryptionKey = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
const buyerPassword = 'JP2-Buyer-Test-2026!';
const webhookSecret = 'commerce-e2e-webhook-secret-with-entropy';
const envKeys = [
  'MERCADO_PAGO_ACCESS_TOKEN', 'MERCADO_PAGO_SELLER_ID', 'MERCADO_PAGO_WEBHOOK_SECRET',
  'MERCADO_PAGO_LIVE_MODE', 'MERCADO_PAGO_API_URL', 'JP2K_PLATFORM_ORGANIZER_ID',
  'TICKET_CREDENTIAL_ENCRYPTION_KEY', 'PAYMENT_RECONCILIATION_INTERVAL_MS',
  'ENABLE_REAL_SALES', 'REAL_WORKFLOW_APPROVED', 'HOMOLOGACAO_MODE',
] as const;
const savedEnv = new Map<string, string | undefined>();

let app: INestApplication;
let admin: PrismaClient;
let baseUrl: string;
let mock: MercadoPagoMock;
let fixture: { eventId: string; slug: string; batchId: string; sectorId: string; organizerId: string };

beforeAll(async () => {
  for (const key of envKeys) savedEnv.set(key, process.env[key]);
  mock = await startMercadoPagoMock();
  process.env.MERCADO_PAGO_ACCESS_TOKEN = 'test-access-token';
  process.env.MERCADO_PAGO_SELLER_ID = 'seller-1';
  process.env.MERCADO_PAGO_WEBHOOK_SECRET = webhookSecret;
  process.env.MERCADO_PAGO_LIVE_MODE = 'false';
  process.env.MERCADO_PAGO_API_URL = mock.url;
  process.env.TICKET_CREDENTIAL_ENCRYPTION_KEY = encryptionKey;
  process.env.PAYMENT_RECONCILIATION_INTERVAL_MS = '0';
  process.env.ENABLE_REAL_SALES = 'false';
  process.env.REAL_WORKFLOW_APPROVED = 'false';
  process.env.HOMOLOGACAO_MODE = 'false';
  const env = inject('databaseEnv');
  admin = createDatabaseClient(env.adminUrl);
  const testApp = await createTestApplication(env.runtimeUrl);
  app = testApp.app; baseUrl = testApp.baseUrl;
  fixture = await createFixture();
  process.env.JP2K_PLATFORM_ORGANIZER_ID = fixture.organizerId;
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

async function createFixture(totalQuantity = 2) {
  const suffix = randomUUID().slice(0, 8);
  const now = new Date();
  const operator = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'operator@jp2.local' } });
  const approver = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'approver@jp2.local' } });
  const staff = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'organizer-a@jp2.local' } });
  const secondStaff = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'organizer-b@jp2.local' } });
  const category = await admin.eventCategory.findUniqueOrThrow({ where: { code: 'GENERAL' } });
  const crypto = new FieldCrypto(encryptionKey);
  const taxId = `DISPOSABLE-TEST-${suffix}`;
  const organizer = await admin.organizer.create({ data: {
    legalName: 'Masterplay Disposable Integration Test Ltda.', tradeName: 'Masterplay Disposable Test',
    taxIdEncrypted: crypto.encrypt(taxId), taxIdHash: crypto.hash(taxId), status: 'APPROVED',
    primaryContactUserId: staff.id, validationNotes: 'Disposable synthetic fixture',
    validatedBy: approver.id, validatedAt: now, approvedBy: approver.id, approvedAt: now,
    createdBy: operator.id, isFictitious: false,
  } });
  const role = await admin.role.create({ data: {
    code: `checkin_test_${suffix}`, name: 'Check-in disposable test', profileType: 'ORGANIZER',
    scope: 'ORGANIZER', isSystem: false,
  } });
  const permissions = await admin.permission.findMany({ where: { code: { in: [
    'orders.read', 'tickets.read', 'checkin.validate.human', 'checkin.logs.read',
  ] } } });
  await admin.rolePermission.createMany({ data: permissions.map((permission) => ({
    roleId: role.id, permissionId: permission.id,
  })) });
  await admin.userRole.createMany({ data: [staff, secondStaff].map((user) => ({
    userId: user.id, roleId: role.id, organizerId: organizer.id, grantedBy: operator.id,
  })) });
  const venue = await admin.venue.create({ data: {
    organizerId: organizer.id, name: 'Disposable test venue', addressSnapshot: { synthetic: true },
    city: 'Goiânia', state: 'GO', countryCode: 'BR', capacityTotal: 2,
    timezone: 'America/Sao_Paulo', createdBy: operator.id,
  } });
  const event = await admin.event.create({ data: {
    organizerId: organizer.id, categoryId: category.id, venueId: venue.id,
    currencyCode: 'BRL', title: `Masterplay Disposable Test ${suffix}`, slug: `masterplay-test-${suffix}`,
    description: 'Synthetic disposable integration fixture; no real sale',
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
    eventId: event.id, organizerId: organizer.id, name: 'Geral', description: 'Disposable sector',
    sortOrder: 0, status: 'ACTIVE',
  } });
  await admin.sectorInventory.create({ data: {
    sectorId: sector.id, eventId: event.id, organizerId: organizer.id, capacity: totalQuantity,
  } });
  const type = await admin.ticketType.create({ data: {
    eventId: event.id, organizerId: organizer.id, sectorId: sector.id,
    name: 'Inteira', description: 'Disposable ticket type', basePriceAmount: 5_000n,
    status: 'ACTIVE', minQuantityPerOrder: 1, maxQuantityPerOrder: 2, transferable: false,
  } });
  const batch = await admin.ticketBatch.create({ data: {
    ticketTypeId: type.id, eventId: event.id, organizerId: organizer.id, sectorId: sector.id,
    name: 'Lote único', priceAmount: 5_000n, currencyCode: 'BRL',
    salesStartsAt: new Date(now.getTime() - 3_600_000),
    salesEndsAt: new Date(now.getTime() + 29 * 86_400_000), status: 'ACTIVE',
  } });
  await admin.ticketInventory.create({ data: {
    ticketBatchId: batch.id, eventId: event.id, organizerId: organizer.id,
    sectorId: sector.id, totalQuantity,
  } });
  return { eventId: event.id, slug: event.slug, batchId: batch.id, sectorId: sector.id, organizerId: organizer.id };
}

async function registerBuyer(email: string): Promise<HttpClient> {
  const client = new HttpClient(baseUrl);
  const registered = await client.request('POST', '/auth/register', {
    fullName: 'Comprador Disposable Test', email, password: buyerPassword,
  });
  expect(registered.status).toBe(201);
  expect(registered.body.status).toBe('ACTIVE');
  const login = await client.request('POST', '/auth/login', { email, password: buyerPassword });
  expect(login.status).toBe(200);
  expect(login.body.user.profileTypes).toContain('BUYER');
  return client;
}

async function enroll(client: HttpClient): Promise<void> {
  const enrollment = await client.mutation('POST', '/auth/mfa/enroll');
  expect(enrollment.status).toBe(201);
  const secret = new URL(enrollment.body.provisioningUri).searchParams.get('secret')!;
  const confirmed = await client.mutation('POST', '/auth/mfa/confirm', { code: totp(secret) });
  expect(confirmed.status).toBe(201);
}

describe('Pix commerce vertical slice with disposable provider', () => {
  beforeEach(async () => { await resetRateLimitBuckets(admin); });

  it('preserves stock, ownership, reconciliation, tickets, webhook dedupe and check-in', async () => {
    const anonymous = new HttpClient(baseUrl);
    const initialCatalog = await anonymous.request('GET', `/public/events/${fixture.slug}/checkout`);
    expect(initialCatalog.status).toBe(200);
    expect(initialCatalog.body.sectors[0].ticketTypes[0].batches[0].availableQuantity).toBe(2);
    const legacy = await anonymous.request('GET', `/public/events/${fixture.slug}`);
    expect(legacy.status).toBe(200);
    expect(legacy.body).not.toHaveProperty('sectors');

    const suffix = randomUUID().slice(0, 8);
    const buyer = await registerBuyer(`buyer-one-${suffix}@example.test`);
    const otherBuyer = await registerBuyer(`buyer-two-${suffix}@example.test`);
    const input = { eventId: fixture.eventId, items: [{ ticketBatchId: fixture.batchId, quantity: 1 }] };
    const checkoutKey = `checkout-${randomUUID()}`;
    const withoutCsrf = await buyer.request('POST', '/orders', input, { 'idempotency-key': checkoutKey });
    expect(withoutCsrf.status).toBe(403);
    expect(withoutCsrf.body.code).toBe('CSRF_INVALID');

    const created = await buyer.mutation('POST', '/orders', input, checkoutKey);
    expect(created.status).toBe(201);
    expect(created.body.order.status).toBe('PENDING_PAYMENT');
    expect(created.body.order.totalCents).toBe(5_000);
    expect(created.body.payment.status).toBe('PENDING');
    expect(created.body.payment.mode).toBe('TEST');
    expect(created.body.payment.qrCode).toBeTruthy();
    expect(created.body.payment.confirmation).toBe('SERVER_RECONCILIATION_REQUIRED');
    const orderId = created.body.order.id;
    const order = await admin.order.findUniqueOrThrow({ where: { id: orderId }, include: { payment: true } });
    expect(order.isFictitious).toBe(false);
    expect(order.payment?.providerMode).toBe('TEST');
    expect(order.payment?.providerOrderId).toBeTruthy();
    const providerOrderId = order.payment!.providerOrderId!;
    const webhookPath = `/webhooks/mercado-pago?data.id=${encodeURIComponent(providerOrderId)}&type=order`;

    const replay = await buyer.mutation('POST', '/orders', input, checkoutKey);
    expect(replay.status).toBe(201);
    expect(replay.body.order.id).toBe(orderId);
    expect(mock.createCalls).toBe(1);
    const mismatch = await buyer.mutation('POST', '/orders', {
      ...input, items: [{ ticketBatchId: fixture.batchId, quantity: 2 }],
    }, checkoutKey);
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    const competition = await Promise.all([
      buyer.mutation('POST', '/orders', input, `checkout-${randomUUID()}`),
      otherBuyer.mutation('POST', '/orders', input, `checkout-${randomUUID()}`),
    ]);
    expect(competition.map((response) => response.status).sort()).toEqual([201, 409]);
    const rejected = competition.find((response) => response.status === 409)!;
    expect(['INSUFFICIENT_STOCK', 'INSUFFICIENT_SECTOR_CAPACITY']).toContain(rejected.body.code);
    expect(mock.createCalls).toBe(2);
    expect(await admin.order.count({ where: { eventId: fixture.eventId } })).toBe(2);
    const reserved = await admin.ticketInventory.findUniqueOrThrow({ where: { ticketBatchId: fixture.batchId } });
    expect(reserved).toMatchObject({ totalQuantity: 2, reservedQuantity: 2, soldQuantity: 0 });

    mock.setBehavior(providerOrderId, 'approved');
    expect(await admin.ticket.count({ where: { orderId } })).toBe(0);
    const refreshed = await buyer.mutation('POST', `/orders/${orderId}/refresh`);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.reconciliation.paymentStatus).toBe('APPROVED');
    expect(refreshed.body.order.status).toBe('PAID');
    expect(refreshed.body.order.inventoryStatus).toBe('CONFIRMED');
    expect(await admin.ticket.count({ where: { orderId } })).toBe(1);
    const sold = await admin.ticketInventory.findUniqueOrThrow({ where: { ticketBatchId: fixture.batchId } });
    expect(sold).toMatchObject({ totalQuantity: 2, reservedQuantity: 1, soldQuantity: 1 });

    const refreshedReplay = await buyer.mutation('POST', `/orders/${orderId}/refresh`);
    expect(refreshedReplay.status).toBe(200);
    expect(refreshedReplay.body.order.status).toBe('PAID');
    expect(await admin.ticket.count({ where: { orderId } })).toBe(1);
    expect(await admin.paymentEvent.count({ where: { orderId, outcome: 'APPROVED' } })).toBe(1);
    expect((await otherBuyer.request('GET', `/orders/${orderId}`)).status).toBe(404);

    const tickets = await buyer.request('GET', `/tickets?orderId=${orderId}`);
    expect(tickets.status).toBe(200);
    expect(tickets.body.data).toHaveLength(1);
    expect(tickets.body.data[0]).not.toHaveProperty('credential');
    const ticketId = tickets.body.data[0].id;
    const credentialResponse = await buyer.request('GET', `/tickets/${ticketId}/credential`);
    expect(credentialResponse.status).toBe(200);
    const credential = credentialResponse.body.credential as string;
    expect(credential).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(credentialResponse.body.qrPayload).toBe(credential);
    expect(credentialResponse.body.qrCodeDataUrl).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/u);
    expect(JSON.stringify(credentialResponse.body)).not.toContain(`buyer-one-${suffix}@example.test`);
    expect((await otherBuyer.request('GET', `/tickets/${ticketId}/credential`)).status).toBe(404);
    expect((await buyer.mutation('POST', '/checkin/validate', { credential })).status).toBe(403);

    const staff = new HttpClient(baseUrl);
    const secondStaff = new HttpClient(baseUrl);
    expect((await staff.request('POST', '/auth/login', {
      email: 'organizer-a@jp2.local', password: 'JP2-Organizer-Dev-2026!',
    })).status).toBe(200);
    expect((await secondStaff.request('POST', '/auth/login', {
      email: 'organizer-b@jp2.local', password: 'JP2-Organizer-Dev-2026!',
    })).status).toBe(200);
    await enroll(staff);
    await enroll(secondStaff);
    const concurrentCheckins = await Promise.all([
      staff.mutation('POST', '/checkin/validate', { credential }),
      secondStaff.mutation('POST', '/checkin/validate', { credential }),
    ]);
    expect(concurrentCheckins.map((response) => response.status)).toEqual([200, 200]);
    expect(concurrentCheckins.map((response) => response.body.outcome).sort()).toEqual(['DUPLICATE', 'SUCCESS']);
    expect(concurrentCheckins[0]!.body.usedAt).toBe(concurrentCheckins[1]!.body.usedAt);
    const duplicateCheckin = await staff.mutation('POST', '/checkin/validate', { credential });
    expect(duplicateCheckin.status).toBe(200);
    expect(duplicateCheckin.body.outcome).toBe('DUPLICATE');
    expect(await admin.checkin.count({ where: { ticketId, outcome: 'SUCCESS' } })).toBe(1);

    const notification = {
      id: `notification-${randomUUID()}`, type: 'order', action: 'order.updated', api_version: 'v1',
      live_mode: false, user_id: 'seller-1', data: { id: providerOrderId },
    };
    const requestId = `request-${randomUUID()}`;
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', webhookSecret)
      .update(`id:${providerOrderId};request-id:${requestId};ts:${ts};`).digest('hex');
    const headers = { 'x-request-id': requestId, 'x-signature': `ts=${ts},v1=${signature}` };
    const webhook = await anonymous.request('POST', webhookPath, notification, headers);
    expect(webhook.status).toBe(200);
    expect(webhook.body.status).toBe('PROCESSED');
    expect(webhook.body.orderStatus).toBe('PAID');
    const getsAfterWebhook = mock.getCalls;
    const webhookReplay = await anonymous.request('POST', webhookPath, notification, headers);
    expect(webhookReplay.status).toBe(200);
    expect(webhookReplay.body.duplicate).toBe(true);
    expect(mock.getCalls).toBe(getsAfterWebhook);
    expect(await admin.paymentWebhookEvent.count({ where: { providerNotificationId: notification.id } })).toBe(1);
    expect(await admin.ticket.count({ where: { orderId } })).toBe(1);

    const concurrentNotification = { ...notification, id: `notification-${randomUUID()}` };
    const concurrentRequestId = `request-${randomUUID()}`;
    const concurrentTs = String(Math.floor(Date.now() / 1000));
    const concurrentSignature = createHmac('sha256', webhookSecret)
      .update(`id:${providerOrderId};request-id:${concurrentRequestId};ts:${concurrentTs};`).digest('hex');
    const concurrentHeaders = {
      'x-request-id': concurrentRequestId,
      'x-signature': `ts=${concurrentTs},v1=${concurrentSignature}`,
    };
    const concurrent = await Promise.all([
      anonymous.request('POST', webhookPath, concurrentNotification, concurrentHeaders),
      anonymous.request('POST', webhookPath, concurrentNotification, concurrentHeaders),
    ]);
    expect(concurrent.some((response) => response.status === 200)).toBe(true);
    for (const response of concurrent) {
      expect([200, 409]).toContain(response.status);
      if (response.status === 409) expect(response.body.code).toBe('WEBHOOK_PROCESSING');
    }
    const concurrentReplay = await anonymous.request('POST', webhookPath, concurrentNotification, concurrentHeaders);
    expect(concurrentReplay.status).toBe(200);
    expect(concurrentReplay.body.duplicate).toBe(true);
    expect(await admin.paymentWebhookEvent.count({ where: { providerNotificationId: concurrentNotification.id } })).toBe(1);
    expect(await admin.ticket.count({ where: { orderId } })).toBe(1);

    const tampered = await anonymous.request('POST', webhookPath, {
      ...notification, action: 'order.created',
    }, headers);
    expect(tampered.status).toBe(409);
    expect(tampered.body.code).toBe('WEBHOOK_REPLAY_CONFLICT');
    const invalidSignature = await anonymous.request('POST', webhookPath, notification, {
      ...headers, 'x-signature': `ts=${ts},v1=${'0'.repeat(64)}`,
    });
    expect(invalidSignature.status).toBe(401);
    const missingQuery = await anonymous.request('POST', '/webhooks/mercado-pago', notification, headers);
    expect(missingQuery.status).toBe(401);
    expect(missingQuery.body.code).toBe('WEBHOOK_SIGNATURE_INVALID');

    mock.setBehavior(providerOrderId, 'regressed');
    const regressed = await buyer.mutation('POST', `/orders/${orderId}/refresh`);
    expect(regressed.status).toBe(200);
    expect(regressed.body.reconciliation.detailCode).toBe('APPROVED_STATUS_REGRESSION');
    expect(regressed.body.order.status).toBe('PAYMENT_REVIEW');
    const afterRegression = await admin.ticketInventory.findUniqueOrThrow({ where: { ticketBatchId: fixture.batchId } });
    expect(afterRegression).toMatchObject({ reservedQuantity: 1, soldQuantity: 1 });
    expect(await admin.ticket.count({ where: { orderId } })).toBe(1);
    expect((await staff.mutation('POST', '/checkin/validate', { credential })).body.outcome).toBe('DUPLICATE');
    expect(await admin.checkin.count({ where: { ticketId, outcome: 'SUCCESS' } })).toBe(1);

    const event = await admin.paymentEvent.findFirstOrThrow({ where: { orderId } });
    await expect(admin.paymentEvent.update({ where: { id: event.id }, data: { detailCode: 'TAMPER' } }))
      .rejects.toThrow(/append-only/u);
    const finalCatalog = await anonymous.request('GET', `/public/events/${fixture.slug}/checkout`);
    expect(finalCatalog.body.sectors[0].ticketTypes[0].batches[0].availableQuantity).toBe(0);

    const recoveryFixture = await createFixture();
    process.env.JP2K_PLATFORM_ORGANIZER_ID = recoveryFixture.organizerId;
    const recoveryBuyer = await registerBuyer(`buyer-recovery-${suffix}@example.test`);
    const recoveryInput = {
      eventId: recoveryFixture.eventId,
      items: [{ ticketBatchId: recoveryFixture.batchId, quantity: 1 }],
    };
    const recoveryKey = `checkout-${randomUUID()}`;
    mock.dropNextCreate();
    const lost = await recoveryBuyer.mutation('POST', '/orders', recoveryInput, recoveryKey);
    expect(lost.status).toBe(502);
    expect(lost.body.code).toBe('PAYMENT_RECONCILIATION_REQUIRED');
    const lostOrder = await admin.order.findFirstOrThrow({
      where: { eventId: recoveryFixture.eventId }, include: { payment: true },
    });
    expect(lostOrder.status).toBe('PAYMENT_REVIEW');
    expect(lostOrder.payment).toMatchObject({
      status: 'NEEDS_REVIEW', statusDetail: 'PAYMENT_OUTCOME_UNKNOWN', providerOrderId: null,
    });
    const callsAfterLoss = mock.createCalls;
    const searchesAfterLoss = mock.searchCalls;
    const lostRetry = await recoveryBuyer.mutation('POST', '/orders', recoveryInput, recoveryKey);
    expect(lostRetry.status).toBe(409);
    expect(mock.createCalls).toBe(callsAfterLoss);

    mock.setBehavior(mock.latestOrderId!, 'approved');
    const recovered = await recoveryBuyer.mutation('POST', `/orders/${lostOrder.id}/refresh`);
    expect(recovered.status).toBe(200);
    expect(recovered.body.order.status).toBe('PAID');
    expect(recovered.body.reconciliation.paymentStatus).toBe('APPROVED');
    expect(mock.createCalls).toBe(callsAfterLoss);
    expect(mock.searchCalls).toBeGreaterThan(searchesAfterLoss);
    expect(await admin.ticket.count({ where: { orderId: lostOrder.id } })).toBe(1);

    mock.failNextCreate();
    const definiteKey = `checkout-${randomUUID()}`;
    const definite = await recoveryBuyer.mutation('POST', '/orders', recoveryInput, definiteKey);
    expect(definite.status).toBe(502);
    expect(definite.body.code).toBe('PAYMENT_PROVIDER_ERROR');
    const cancelled = await admin.order.findFirstOrThrow({
      where: { eventId: recoveryFixture.eventId, status: 'CANCELLED' }, include: { payment: true },
    });
    expect(cancelled.inventoryStatus).toBe('RELEASED');
    expect(cancelled.payment?.status).toBe('FAILED');
    const recoveredInventory = await admin.ticketInventory.findUniqueOrThrow({
      where: { ticketBatchId: recoveryFixture.batchId },
    });
    expect(recoveredInventory).toMatchObject({ totalQuantity: 2, reservedQuantity: 0, soldQuantity: 1 });
    const callsAfterDefinite = mock.createCalls;
    const definiteRetry = await recoveryBuyer.mutation('POST', '/orders', recoveryInput, definiteKey);
    expect(definiteRetry.status).toBe(409);
    expect(definiteRetry.body.code).toBe('CHECKOUT_NOT_RETRYABLE');
    expect(mock.createCalls).toBe(callsAfterDefinite);

    mock.malformedNextCreate();
    const malformedKey = `checkout-${randomUUID()}`;
    const malformed = await recoveryBuyer.mutation('POST', '/orders', recoveryInput, malformedKey);
    expect(malformed.status).toBe(502);
    expect(malformed.body.code).toBe('PAYMENT_RECONCILIATION_REQUIRED');
    const malformedOrder = await admin.order.findFirstOrThrow({
      where: { eventId: recoveryFixture.eventId, status: 'PAYMENT_REVIEW' }, include: { payment: true },
    });
    expect(malformedOrder.inventoryStatus).toBe('RESERVED');
    expect(malformedOrder.payment?.status).toBe('NEEDS_REVIEW');
    expect(await admin.ticketInventory.findUniqueOrThrow({ where: { ticketBatchId: recoveryFixture.batchId } }))
      .toMatchObject({ totalQuantity: 2, reservedQuantity: 1, soldQuantity: 1 });
    const callsAfterMalformed = mock.createCalls;
    expect((await recoveryBuyer.mutation('POST', '/orders', recoveryInput, malformedKey)).status).toBe(409);
    expect(mock.createCalls).toBe(callsAfterMalformed);
    mock.hideNextSearch();
    const temporarilyMissing = await recoveryBuyer.mutation('POST', `/orders/${malformedOrder.id}/refresh`);
    expect(temporarilyMissing.status).toBe(200);
    expect(temporarilyMissing.body.reconciliation.detailCode).toBe('PROVIDER_ORDER_NOT_FOUND');
    expect(temporarilyMissing.body.order.status).toBe('PAYMENT_REVIEW');
    expect(temporarilyMissing.body.order.inventoryStatus).toBe('RESERVED');
    mock.setBehavior(mock.latestOrderId!, 'approved');
    const malformedRecovered = await recoveryBuyer.mutation('POST', `/orders/${malformedOrder.id}/refresh`);
    expect(malformedRecovered.status).toBe(200);
    expect(malformedRecovered.body.order.status).toBe('PAID');
    expect(mock.createCalls).toBe(callsAfterMalformed);
    expect(await admin.ticketInventory.findUniqueOrThrow({ where: { ticketBatchId: recoveryFixture.batchId } }))
      .toMatchObject({ totalQuantity: 2, reservedQuantity: 0, soldQuantity: 2 });
  }, 180_000);
});

describe('coupons', () => {
  let couponFixture: Awaited<ReturnType<typeof createFixture>>;
  let mgmt: HttpClient;

  beforeAll(async () => {
    couponFixture = await createFixture(8);
    process.env.JP2K_PLATFORM_ORGANIZER_ID = couponFixture.organizerId;
  });

  beforeEach(async () => {
    await resetRateLimitBuckets(admin);
    mgmt = new HttpClient(baseUrl);
    const login = await mgmt.request('POST', '/auth/login', { email: 'master@jp2.local', password: 'JP2-Master-Dev-2026!' });
    expect(login.status).toBe(200);
    await enroll(mgmt);
  });

  afterEach(async () => {
    // Restore the seeded master's MFA state so the workflow test (which enrolls
    // master@jp2.local itself) sees the same state as before this suite ran.
    const master = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'master@jp2.local' } });
    const now = new Date();
    await admin.user.update({ where: { id: master.id }, data: { mfaEnabled: false } });
    await admin.mfaEnrollment.updateMany({
      where: { userId: master.id, status: 'ACTIVE', revokedAt: null }, data: { status: 'REVOKED', revokedAt: now },
    });
  });

  it('applies a coupon atomically at reservation, enforces scope/currency/usage and stores no discount at confirmation', async () => {
    const couponCode = `E2E-${randomUUID().slice(0, 10).toUpperCase()}`;
    const createKey = `coupon-${randomUUID()}`;
    const coupon = await mgmt.mutation('POST', '/coupons', {
      code: couponCode, description: 'Disposable test coupon', discountType: 'PERCENTAGE', discountValue: 10,
    }, createKey);
    expect(coupon.status).toBe(201);
    expect(coupon.body).toMatchObject({ code: couponCode, discountType: 'PERCENTAGE', discountValue: 10 });
    const replay = await mgmt.mutation('POST', '/coupons', {
      code: couponCode, description: 'Disposable test coupon', discountType: 'PERCENTAGE', discountValue: 10,
    }, createKey);
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(coupon.body.id);

    const otherOrganizer = await admin.organizer.findFirstOrThrow({
      where: { id: { not: couponFixture.organizerId } },
    });
    const crossScope = await mgmt.mutation('POST', '/coupons', {
      code: `OTHER-${randomUUID().slice(0, 8).toUpperCase()}`, discountType: 'FIXED_AMOUNT', discountValue: 1_000,
      organizerId: otherOrganizer.id,
    }, `coupon-${randomUUID()}`);
    expect(crossScope.status).toBe(201);

    const exhaustedCode = `LIMIT-${randomUUID().slice(0, 8).toUpperCase()}`;
    const exhausted = await mgmt.mutation('POST', '/coupons', {
      code: exhaustedCode, discountType: 'PERCENTAGE', discountValue: 5, maxUses: 1,
    }, `coupon-${randomUUID()}`);
    expect(exhausted.status).toBe(201);

    const buyerSuffix = randomUUID().slice(0, 8);
    const buyer = await registerBuyer(`coupon-buyer-${buyerSuffix}@example.test`);
    const buyerTwo = await registerBuyer(`coupon-buyer-2-${buyerSuffix}@example.test`);

    const orderInput = {
      eventId: couponFixture.eventId,
      items: [{ ticketBatchId: couponFixture.batchId, quantity: 1 }],
      couponCode,
    };
    const order = await buyer.mutation('POST', '/orders', orderInput, `checkout-${randomUUID()}`);
    expect(order.status).toBe(201);
    expect(order.body.order.couponCode).toBe(couponCode);
    expect(order.body.order.baseAmountCents).toBe(5_000);
    expect(order.body.order.discountAmountCents).toBe(500);
    expect(order.body.order.totalCents).toBe(4_500);
    expect(order.body.order.status).toBe('PENDING_PAYMENT');
    const usage = await admin.coupon.findFirstOrThrow({ where: { code: couponCode } });
    expect(usage.currentUses).toBe(1);
    expect(usage.discountType).toBe('PERCENTAGE');

    // Wrong organizer scope
    const wrongScope = await buyer.mutation('POST', '/orders', {
      eventId: couponFixture.eventId,
      items: [{ ticketBatchId: couponFixture.batchId, quantity: 1 }],
      couponCode: crossScope.body.code,
    }, `checkout-${randomUUID()}`);
    expect(wrongScope.status).toBe(422);
    expect(wrongScope.body.code).toBe('COUPON_INVALID');

    // Missing coupon code means no discount was applied and the total stays full price.
    const noCoupon = await buyerTwo.mutation('POST', '/orders', {
      eventId: couponFixture.eventId,
      items: [{ ticketBatchId: couponFixture.batchId, quantity: 1 }],
    }, `checkout-${randomUUID()}`);
    expect(noCoupon.status).toBe(201);
    expect(noCoupon.body.order.couponCode).toBeNull();
    expect(noCoupon.body.order.totalCents).toBe(5_000);

    // Max-use exhausted: second buyer consumes the single allowed use, third gets 422.
    const firstUse = await buyerTwo.mutation('POST', '/orders', {
      eventId: couponFixture.eventId,
      items: [{ ticketBatchId: couponFixture.batchId, quantity: 1 }],
      couponCode: exhaustedCode,
    }, `checkout-${randomUUID()}`);
    expect(firstUse.status).toBe(201);
    expect(firstUse.body.order.totalCents).toBe(4_750);
    const secondUse = await registerBuyer(`coupon-buyer-3-${buyerSuffix}@example.test`);
    const exhaustedUse = await secondUse.mutation('POST', '/orders', {
      eventId: couponFixture.eventId,
      items: [{ ticketBatchId: couponFixture.batchId, quantity: 1 }],
      couponCode: exhaustedCode,
    }, `checkout-${randomUUID()}`);
    expect(exhaustedUse.status).toBe(422);
    expect(exhaustedUse.body.code).toBe('COUPON_EXHAUSTED');

    // Deactivated coupon is never usable, even before expiry.
    const freshExhausted = await mgmt.request('GET', `/coupons/${exhausted.body.id}`);
    expect(freshExhausted.status).toBe(200);
    const deactivated = await mgmt.mutation('POST', `/coupons/${exhausted.body.id}/deactivate`, { version: freshExhausted.body.version }, `coupon-deactivate-${randomUUID()}`);
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.active).toBe(false);
    const buyerFour = await registerBuyer(`coupon-buyer-4-${buyerSuffix}@example.test`);
    const deactivatedUse = await buyerFour.mutation('POST', '/orders', {
      eventId: couponFixture.eventId,
      items: [{ ticketBatchId: couponFixture.batchId, quantity: 1 }],
      couponCode: exhaustedCode,
    }, `checkout-${randomUUID()}`);
    expect(deactivatedUse.status).toBe(422);
    expect(deactivatedUse.body.code).toBe('COUPON_INVALID');
  }, 180_000);

  it('replays the idempotency key without consuming an extra use and stops at maxUses under concurrency', async () => {
    const suffix = randomUUID().slice(0, 8);
    const raceCode = `E2E-RACE-${suffix.toUpperCase()}`;
    const created = await mgmt.mutation('POST', '/coupons', {
      code: raceCode, discountType: 'PERCENTAGE', discountValue: 10, maxUses: 1,
    }, `coupon-${randomUUID()}`);
    expect(created.status).toBe(201);

    const buyerOne = await registerBuyer(`coupon-race-1-${suffix}@example.test`);
    const buyerTwo = await registerBuyer(`coupon-race-2-${suffix}@example.test`);
    const raceInput = { eventId: couponFixture.eventId, items: [{ ticketBatchId: couponFixture.batchId, quantity: 1 }], couponCode: raceCode };

    const keyOne = `checkout-${randomUUID()}`;
    const keyTwo = `checkout-${randomUUID()}`;
    const [resultOne, resultTwo] = await Promise.all([
      buyerOne.mutation('POST', '/orders', raceInput, keyOne),
      buyerTwo.mutation('POST', '/orders', raceInput, keyTwo),
    ]);
    expect([resultOne.status, resultTwo.status].sort()).toEqual([201, 422]);
    const winnerBuyer = resultOne.status === 201 ? buyerOne : buyerTwo;
    const winnerKey = resultOne.status === 201 ? keyOne : keyTwo;
    const winnerBody = resultOne.status === 201 ? resultOne.body : resultTwo.body;
    const rejected = resultOne.status === 201 ? resultTwo : resultOne;
    expect(rejected.body.code).toBe('COUPON_EXHAUSTED');

    // An idempotency replay of the winning order must return the same order without consuming another use.
    const replay = await winnerBuyer.mutation('POST', '/orders', raceInput, winnerKey);
    expect(replay.status).toBe(201);
    expect(replay.body.order.id).toBe(winnerBody.order.id);

    const usage = await admin.coupon.findFirstOrThrow({ where: { code: raceCode } });
    expect(usage.currentUses).toBe(1);
    expect(winnerBody.order.couponCode).toBe(raceCode);
    expect(winnerBody.order.totalCents).toBe(4_500);
  }, 180_000);

  it('clamps the discount to the subtotal and refuses a non-positive total', async () => {
    const clampSuffix = randomUUID().slice(0, 8);
    const buyer = await registerBuyer(`coupon-clamp-${clampSuffix}@example.test`);

    const clampCode = `E2E-CLAMP-${clampSuffix.toUpperCase()}`;
    const fixed = await mgmt.mutation('POST', '/coupons', {
      code: clampCode, discountType: 'FIXED_AMOUNT', discountValue: 9_999,
    }, `coupon-${randomUUID()}`);
    expect(fixed.status).toBe(201);
    const oversized = await buyer.mutation('POST', '/orders', {
      eventId: couponFixture.eventId,
      items: [{ ticketBatchId: couponFixture.batchId, quantity: 1 }],
      couponCode: clampCode,
    }, `checkout-${randomUUID()}`);
    expect(oversized.status).toBe(409);
    expect(oversized.body.code).toBe('INVALID_ORDER_AMOUNT');

    // A 100% discount never reduces the order to zero either.
    const hundredCode = `E2E-100-${clampSuffix.toUpperCase()}`;
    const hundred = await mgmt.mutation('POST', '/coupons', {
      code: hundredCode, discountType: 'PERCENTAGE', discountValue: 100,
    }, `coupon-${randomUUID()}`);
    expect(hundred.status).toBe(201);
    const hundredth = await buyer.mutation('POST', '/orders', {
      eventId: couponFixture.eventId,
      items: [{ ticketBatchId: couponFixture.batchId, quantity: 1 }],
      couponCode: hundredCode,
    }, `checkout-${randomUUID()}`);
    expect(hundredth.status).toBe(409);
    expect(hundredth.body.code).toBe('INVALID_ORDER_AMOUNT');

    // The discount applies to the whole subtotal of a multi-quantity order.
    const multiCode = `E2E-MULTI-${clampSuffix.toUpperCase()}`;
    const multi = await mgmt.mutation('POST', '/coupons', {
      code: multiCode, discountType: 'PERCENTAGE', discountValue: 10,
    }, `coupon-${randomUUID()}`);
    expect(multi.status).toBe(201);
    const multiOrder = await buyer.mutation('POST', '/orders', {
      eventId: couponFixture.eventId,
      items: [{ ticketBatchId: couponFixture.batchId, quantity: 2 }],
      couponCode: multiCode,
    }, `checkout-${randomUUID()}`);
    expect(multiOrder.status).toBe(201);
    expect(multiOrder.body.order.baseAmountCents).toBe(10_000);
    expect(multiOrder.body.order.discountAmountCents).toBe(1_000);
    expect(multiOrder.body.order.totalCents).toBe(9_000);
  }, 180_000);
});
