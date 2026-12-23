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
import { createHmac } from 'node:crypto';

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
    onboardingStatus: 'APPROVED', registrationType: 'PJ',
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


/** Create (or reuse) the VALIDATED, enabled receiving account for the fixture organizer. */
async function ensureAccount(mgmt: HttpClient, organizerId: string, suffix: string) {
  const existing = await mgmt.request('GET', `/finance/accounts?organizerId=${organizerId}`);
  const found = existing.status === 200 ? existing.body.items[0] : null;
  if (found) return found;
  const created = await mgmt.mutation('POST', '/finance/accounts', {
    organizerId,
    beneficiaryName: `Masterplay Finance ${suffix}`,
    documentType: 'CNPJ',
    document: `123456780001${suffix}`.replace(/[^0-9]/g, '').slice(0, 14).padEnd(14, '0'),
    bankType: 'pix',
    pixKey: `finance-test-${suffix}@example.com`,
    validationStatus: 'VALIDATED',
    payoutEnabled: true,
  }, `account-${suffix}-${randomUUID()}`);
  expect(created.status).toBe(201);
  return created.body;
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

  it('lets an approved organizer request a payout that tracks to paid', async () => {
    const suffix = randomUUID().slice(0, 8);
    const buyer = await registerBuyer(`finance-payout-${suffix}@example.test`);
    const created = await buyer.mutation('POST', '/orders', {
      eventId: fixture.eventId, items: [{ ticketBatchId: fixture.batchId, quantity: 1 }],
    }, `checkout-${randomUUID()}`);
    expect(created.status).toBe(201);
    const orderId = created.body.order.id;
    const providerOrderId = (await admin.payment.findUniqueOrThrow({ where: { orderId } })).providerOrderId!;
    mock.setBehavior(providerOrderId, 'approved');
    const refreshed = await buyer.mutation('POST', `/orders/${orderId}/refresh`);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.order.status).toBe('PAID');

    // A dedicated organizer user, self-scoped to the fixture organizer.
    const organizerPassword = 'JP2-Payout-Organizer-2026!';
    const passwordDigest = await hash(organizerPassword, { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
    const organizerScopeRole = await admin.role.findUniqueOrThrow({ where: { code: 'organizer_scope' } });
    const organizerUser = await admin.user.create({ data: {
      emailNormalized: `payout-o-${suffix}@example.test`, email: `payout-o-${suffix}@example.test`,
      fullName: 'Payout organizer test', passwordHash: passwordDigest, status: 'ACTIVE',
    } });
    const operator = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'operator@jp2.local' } });
    await admin.userRole.create({ data: {
      userId: organizerUser.id, roleId: organizerScopeRole.id, organizerId: fixture.organizerId, grantedBy: operator.id,
    } });
    const org = new HttpClient(baseUrl);
    const orgLogin = await org.request('POST', '/auth/login', { email: organizerUser.email, password: organizerPassword });
    expect(orgLogin.status).toBe(200);

    const balanceBefore = await org.request('GET', `/finance/balance?organizerId=${fixture.organizerId}`);
    expect(balanceBefore.status).toBe(200);
    expect(balanceBefore.body.organizerId).toBe(fixture.organizerId);
    const available = balanceBefore.body.availableCents as number;
    expect(available).toBeGreaterThan(0);

    // A payout larger than the available balance is refused.
    const tooBig = await org.mutation('POST', '/finance/payouts', {
      amountCents: available + 100, reason: 'Valor acima do saldo',
    }, `payout-too-big-${randomUUID()}`);
    expect(tooBig.status).toBe(409);
    expect(tooBig.body.code).toBe('PAYOUT_EXCEEDS_AVAILABLE');

    const amount = Math.min(available, 4_000);
    const payoutKey = `payout-${randomUUID()}`;
    const payoutCreate = await org.mutation('POST', '/finance/payouts', {
      amountCents: amount, reason: 'Repasse organizador mensal',
    }, payoutKey);
    expect(payoutCreate.status).toBe(201);
    expect(payoutCreate.body.status).toBe('REQUESTED');
    expect(payoutCreate.body.organizerId).toBe(fixture.organizerId);
    const payoutId = payoutCreate.body.id as string;

    // Idempotent replay returns the same payout.
    const replay = await org.mutation('POST', '/finance/payouts', {
      amountCents: amount, reason: 'Repasse organizador mensal',
    }, payoutKey);
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(payoutId);

    // The pending request reduces the available balance.
    const balanceAfter = await org.request('GET', `/finance/balance?organizerId=${fixture.organizerId}`);
    expect(balanceAfter.status).toBe(200);
    expect(balanceAfter.body.availableCents).toBe(available - amount);

    // The organizer cannot approve their own payout.
    const selfApprove = await org.mutation('POST', `/finance/payouts/${payoutId}/approve`, {}, `approve-self-${randomUUID()}`);
    expect(selfApprove.status).toBe(403);

    // The organizer receiving account must exist, validated and enabled.
    const account = await ensureAccount(mgmt, fixture.organizerId, suffix);
    expect(account.validationStatus).toBe('VALIDATED');
    expect(account.payoutEnabled).toBe(true);

    // The internal master approves — the payout is accepted by the provider
    // and now awaits confirmation (APPROVED, not PROCESSING/PAID).
    const approveKey = `payout-approve-${randomUUID()}`;
    const approve = await mgmt.mutation('POST', `/finance/payouts/${payoutId}/approve`, {}, approveKey);
    expect(approve.status).toBe(200);
    expect(approve.body.status).toBe('APPROVED');
    expect(approve.body.providerPayoutId).toMatch(/^payout_sim_/u);

    // Ledgers: a PAYOUT_HOLD reservation was recorded exactly once.
    const holds = await mgmt.request('GET', '/finance/ledger?kind=PAYOUT_HOLD&limit=5');
    expect(holds.status).toBe(200);
    expect(holds.body.items.some((item: { correlationId: string }) => item.correlationId === approve.body.correlationId)).toBe(true);

    // The internal master cannot cancel an approved payout either.
    const cancelApproved = await mgmt.mutation('POST', `/finance/payouts/${payoutId}/cancel`, {}, `payout-cancel-${randomUUID()}`);
    expect(cancelApproved.status).toBe(409);

    // Process advances APPROVED → PROCESSING (the provider is still async).
    const process = await mgmt.mutation('POST', `/finance/payouts/${payoutId}/process`, {}, `payout-process-${randomUUID()}`);
    expect(process.status).toBe(200);
    expect(process.body.status).toBe('PROCESSING');

    // mark-paid confirms the payout only after the provider confirms it.
    const markPaidKey = `payout-paid-${randomUUID()}`;
    const markPaid = await mgmt.mutation('POST', `/finance/payouts/${payoutId}/mark-paid`, {}, markPaidKey);
    expect(markPaid.status).toBe(200);
    expect(markPaid.body.status).toBe('PAID');

    // One PAYOUT_PAID ledger entry is recorded exactly once.
    const debits = await mgmt.request('GET', '/finance/ledger?kind=PAYOUT_PAID&limit=5');
    expect(debits.status).toBe(200);
    expect(debits.body.items.some((item: { correlationId: string }) => item.correlationId === approve.body.correlationId)).toBe(true);

    // The internal master sees the payout in the list; the organizer sees their own.
    const mgmtList = await mgmt.request('GET', `/finance/payouts?organizerId=${fixture.organizerId}&status=PAID`);
    expect(mgmtList.status).toBe(200);
    expect(mgmtList.body.items.some((item: { id: string }) => item.id === payoutId)).toBe(true);
    const orgList = await org.request('GET', `/finance/payouts?organizerId=${fixture.organizerId}`);
    expect(orgList.status).toBe(200);
    expect(orgList.body.items.every((item: { requestedBy: string }) => item.requestedBy === organizerUser.id)).toBe(true);

    // The event report is computed from ledger + orders.
    const report = await org.request('GET', `/finance/events/${fixture.eventId}/report`);
    expect(report.status).toBe(200);
    expect(report.body.eventId).toBe(fixture.eventId);
    expect(report.body.ordersTotal).toBeGreaterThan(0);
    expect(report.body.refundedCents).toBeGreaterThanOrEqual(0);
  }, 240_000);


  it('confirms a payout through a signed provider webhook, idempotently', async () => {
    const suffix = randomUUID().slice(0, 8);
    // Configure the test provider with a webhook secret (internal admin only).
    const configKey = `provider-${randomUUID()}`;
    const config = await mgmt.mutation('POST', '/finance/provider-configs', {
      providerCode: 'test-simulator', environment: 'test', enabled: true,
      webhookSecret: 'finance-e2e-webhook-secret-1234',
    }, configKey);
    expect(config.status).toBe(201);
    expect(config.body.webhookSecretConfigured).toBe(true);
    expect(JSON.stringify(config.body)).not.toContain('finance-e2e-webhook-secret-1234');

    // Trigger the full lifecycle via API: request → approve (no markPaid).
    const buyer = await registerBuyer(`finance-webhook-${suffix}@example.test`);
    const created = await buyer.mutation('POST', '/orders', {
      eventId: fixture.eventId, items: [{ ticketBatchId: fixture.batchId, quantity: 1 }],
    }, `checkout-${randomUUID()}`);
    expect(created.status).toBe(201);
    const orderId = created.body.order.id;
    const providerOrderId = (await admin.payment.findUniqueOrThrow({ where: { orderId } })).providerOrderId!;
    mock.setBehavior(providerOrderId, 'approved');
    const refreshed = await buyer.mutation('POST', `/orders/${orderId}/refresh`);
    expect(refreshed.body.order.status).toBe('PAID');

    const account = await ensureAccount(mgmt, fixture.organizerId, suffix);
    expect(account.validationStatus).toBe('VALIDATED');

    const balance = await mgmt.request('GET', `/finance/balance?organizerId=${fixture.organizerId}`);
    expect(balance.status).toBe(200);
    const available = balance.body.availableCents as number;
    const amount = Math.min(available, 3_000);
    const payoutKey = `payout-${randomUUID()}`;
    const payoutCreate = await mgmt.mutation('POST', '/finance/payouts', {
      organizerId: fixture.organizerId, amountCents: amount, reason: 'Webhook confirmation test',
    }, payoutKey);
    expect(payoutCreate.status).toBe(201);
    const payoutId = payoutCreate.body.id as string;
    const approve = await mgmt.mutation('POST', `/finance/payouts/${payoutId}/approve`, {}, `approve-${randomUUID()}`);
    expect(approve.status).toBe(200);
    expect(approve.body.status).toBe('APPROVED');
    const providerPayoutId = approve.body.providerPayoutId as string;
    expect(providerPayoutId).toMatch(/^payout_sim_/u);

    // Signed webhook: provider reports the transfer paid.
    const occurredAt = new Date().toISOString();
    const providerEventId = `evt-${randomUUID()}`;
    const ts = Math.floor(Date.now() / 1000);
    const manifest = `${providerPayoutId}:${providerEventId}:paid:${occurredAt}:${ts}`;
    const signature = createHmac('sha256', 'finance-e2e-webhook-secret-1234').update(manifest, 'utf8').digest('hex');
    const webhookBody = JSON.stringify({
      providerPayoutId, providerEventId, event: 'paid', occurredAt,
    });
    const webhook = await fetch(`${baseUrl}/webhooks/payouts`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-payout-signature': signature,
        'x-payout-timestamp': String(ts),
      },
      body: webhookBody,
    });
    expect(webhook.status).toBe(200);
    const webhookResult = await webhook.json();
    expect(webhookResult).toMatchObject({ received: true, duplicate: false, payoutId });

    const afterWebhook = await mgmt.request('GET', `/finance/payouts/${payoutId}`);
    expect(afterWebhook.body.status).toBe('PAID');

    // A retry of the same event is an idempotent no-op.
    const replay = await fetch(`${baseUrl}/webhooks/payouts`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-payout-signature': signature,
        'x-payout-timestamp': String(ts),
      },
      body: webhookBody,
    });
    const replayResult = await replay.json();
    expect(replayResult).toMatchObject({ received: true, duplicate: true });
  }, 240_000);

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
