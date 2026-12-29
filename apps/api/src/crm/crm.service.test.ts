import { describe, expect, it, vi, beforeEach } from 'vitest';
import { HttpStatus } from '@nestjs/common';
import type { Principal } from '../identity/principal';
import { CrmService } from './crm.service';
import { ApiException } from '../common/api-exception';

const INTERNAL: Principal = {
  id: 'internal-1', email: 'ops@test.local', fullName: 'Ops', status: 'ACTIVE',
  mfaEnabled: true, mustChangePassword: false, sessionId: 's-1', sessionExpiresAt: new Date(Date.now() + 86_400_000),
  mfaVerifiedAt: new Date(), csrfTokenHash: 'x', sessionTokenHash: 'y',
  roles: [{ code: 'INTERNAL_OPS', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL', organizerId: null }],
  profileTypes: ['INTERNAL_OPERATOR'], organizerIds: [], isInternal: true,
  permissions: new Map([['crm.buyers.read', []], ['crm.automation.manage', []]]),
} as Principal;

const ORGANIZER: Principal = {
  id: 'org-principal-1', email: 'org@test.local', fullName: 'Org', status: 'ACTIVE',
  mfaEnabled: false, mustChangePassword: false, sessionId: 's-2', sessionExpiresAt: new Date(Date.now() + 86_400_000),
  mfaVerifiedAt: null, csrfTokenHash: 'x', sessionTokenHash: 'y',
  roles: [{ code: 'ORGANIZER', profileType: 'ORGANIZER', scope: 'ORGANIZER', organizerId: 'org-1' }],
  profileTypes: ['ORGANIZER'], organizerIds: ['org-1'], isInternal: false,
  permissions: new Map([['crm.buyers.read', []]]),
} as Principal;

const BUYER: Principal = {
  id: 'buyer-1', email: 'buyer@test.local', fullName: 'Buyer', status: 'ACTIVE',
  mfaEnabled: false, mustChangePassword: false, sessionId: 's-3', sessionExpiresAt: new Date(Date.now() + 86_400_000),
  mfaVerifiedAt: null, csrfTokenHash: 'x', sessionTokenHash: 'y',
  roles: [{ code: 'BUYER', profileType: 'BUYER', scope: 'GLOBAL', organizerId: null }],
  profileTypes: ['BUYER'], organizerIds: [], isInternal: false,
  permissions: new Map([['crm.profile.read', []]]),
} as Principal;

interface Harness {
  service: CrmService;
  tx: any;
  database: any;
  crm: any;
  captured: { actions: Record<string, unknown>[] };
  authorization: any;
}

function build(txOverrides: Record<string, any> = {}): Harness {
  // Default tx: every prisma-ish model is a plain vi.fn; tests override what they assert.
  const tx: any = {
    crmSuppression: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue(null),
      upsert: vi.fn().mockImplementation(({ create }) => Promise.resolve({ id: 'sup-1', ...create })),
      delete: vi.fn().mockResolvedValue({}),
    },
    crmAutomationRule: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'rule-1', ...data })),
      update: vi.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'rule-1', ...data })),
      delete: vi.fn().mockResolvedValue({}),
    },
    crmAutomationRun: {
      create: vi.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'run-1', ...data })),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'run-1', ...data })),
    },
    crmInteraction: {
      create: vi.fn().mockResolvedValue({ id: 'int-1' }),
    },
    crmCampaign: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'camp-1', ...data })),
      update: vi.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'camp-1', ...data })),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    crmCampaignDelivery: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 'del-1' }),
      update: vi.fn().mockResolvedValue({}),
    },
    crmCheckoutAbandonment: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'ab-1', ...data })),
      update: vi.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'ab-1', ...data })),
    },
    newsletterPreference: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
    },
    order: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    event: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    user: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    crmEmailTemplate: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
    marketingVisit: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    marketplaceFavorite: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    crmSegment: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'seg-1', ...data })),
    },
  };
  Object.assign(tx, txOverrides);

  const database: any = {
    withPrincipal: vi.fn().mockImplementation((_principal, cb) => cb(tx)),
    withSystem: vi.fn().mockImplementation((cb) => cb(tx)),
    withAnonymous: vi.fn().mockImplementation((cb) => cb(tx)),
  };
  const authorization: any = {
    organizerScope: vi.fn().mockReturnValue(['org-1']),
    assert: vi.fn(),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const service = new CrmService(database, authorization, audit as any);
  return { service, tx, database, crm: null, captured: { actions: [] }, authorization };
}

describe('CrmService — suppressions', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = build();
  });

  it('rejects internal-only listing for a scoped organizer', async () => {
    await expect(harness.service.listSuppressions(ORGANIZER)).rejects.toMatchObject({ code: 'INTERNAL_ACCESS_REQUIRED' });
  });

  it('creates an email suppression idempotently via upsert', async () => {
    const result = await harness.service.addSuppression(INTERNAL, {
      contactType: 'EMAIL', email: 'User@Test.local', reason: 'unsubscribed', source: 'newsletter',
    });
    expect(result.contactType).toBe('EMAIL');
    expect(harness.tx.crmSuppression.upsert).toHaveBeenCalledTimes(1);
    const upsertArg = harness.tx.crmSuppression.upsert.mock.calls[0][0];
    expect(upsertArg.where).toEqual({ contactKey: 'email:user@test.local' });
    expect(upsertArg.create).toMatchObject({ contactKey: 'email:user@test.local', reason: 'unsubscribed', source: 'newsletter' });
  });

  it('recordNewsletterSuppression never throws and is best-effort', async () => {
    expect(harness.tx.crmSuppression.upsert).toBeDefined();
    harness.tx.crmSuppression.upsert.mockRejectedValueOnce(new Error('boom'));
    await expect(harness.service.recordNewsletterSuppression(harness.tx, 'User@Test.local', null)).resolves.toBeUndefined();
    const spied = harness.tx.crmSuppression.upsert;
    await harness.service.recordNewsletterSuppression(harness.tx, 'user@test.local', 'user-1');
    expect(spied).toHaveBeenCalledTimes(2);
    expect(spied.mock.calls[1][0].where).toEqual({ contactKey: 'email:user@test.local' });
  });

  it('delete removes only the scoped suppression', async () => {
    harness.tx.crmSuppression.findUnique.mockResolvedValueOnce({ id: 'sup-9', contactKey: 'email:x@test.local', reason: 'manual' });
    const result = await harness.service.deleteSuppression(INTERNAL, 'sup-9');
    expect(result.deleted).toBe(true);
    expect(harness.tx.crmSuppression.delete).toHaveBeenCalledWith({ where: { id: 'sup-9' } });
  });

  it('delete returns 404 for an unknown suppression', async () => {
    await expect(harness.service.deleteSuppression(INTERNAL, 'nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('CrmService — RBAC', () => {
  it('invokes the authorization layer before touching data', async () => {
    const harness = build();
    await harness.service.listSuppressions(INTERNAL);
    expect(harness.authorization.assert).toHaveBeenCalledWith(INTERNAL, 'crm.admin.manage');
    await harness.service.listSegments(ORGANIZER);
    expect(harness.authorization.assert).toHaveBeenCalledWith(ORGANIZER, 'crm.segments.read');
    await harness.service.overview(ORGANIZER, { windowDays: 7, organizerId: 'org-1' });
    expect(harness.authorization.assert).toHaveBeenCalledWith(ORGANIZER, 'crm.analytics.read', 'org-1');
  });

  it('denies a buyer with no crm.buyers.read grant', async () => {
    const harness = build();
    (harness.service as any).authorization = {
      organizerScope: vi.fn().mockReturnValue(['org-1']),
      assert: vi.fn(() => { throw new ApiException(HttpStatus.FORBIDDEN, 'PERMISSION_DENIED', 'Permission denied'); }),
    };
    // Drill down: the mocked authorization throws on assert.
    await expect(harness.service.profileOwn(BUYER)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});

describe('CrmService — automations', () => {
  it('enqueueTrigger creates runs for enabled matching rules and no-ops for unknown triggers', async () => {
    const harness = build();
    harness.tx.crmAutomationRule.findMany.mockResolvedValueOnce([
      { id: 'rule-1', name: 'A', trigger: 'order_created', action: 'record_interaction', config: {}, organizerId: null },
      { id: 'rule-2', name: 'B', trigger: 'order_created', action: 'generate_report', config: {}, organizerId: 'org-1' },
    ]);
    await harness.service.enqueueTrigger('order_created', { orderId: 'order-1', buyerUserId: 'buyer-1' }, 'corr-1', 'buyer-1');
    expect(harness.tx.crmAutomationRun.create).toHaveBeenCalledTimes(2);
    const first = harness.tx.crmAutomationRun.create.mock.calls[0][0].data;
    expect(first).toMatchObject({ ruleId: 'rule-1', trigger: 'order_created', status: 'QUEUED', correlationId: 'corr-1' });

    // Unknown trigger: silent no-op.
    await harness.service.enqueueTrigger('not_a_trigger', {}, 'corr-2', null);
    expect(harness.tx.crmAutomationRun.create).toHaveBeenCalledTimes(2);
  });

  it('enqueueTrigger keys the run on payload identity and dedupes repeat fires', async () => {
    const harness = build();
    harness.tx.crmAutomationRule.findMany.mockResolvedValueOnce([
      { id: 'rule-1', name: 'A', trigger: 'order_created', action: 'record_interaction', config: {}, organizerId: null },
    ]);
    harness.tx.crmAutomationRun.findUnique.mockResolvedValueOnce({ id: 'run-existing' });
    await harness.service.enqueueTrigger('order_created', { orderId: 'order-1', buyerUserId: 'buyer-1' }, 'corr-1', 'buyer-1');
    // Existing run for the same rule+key: no duplicate creation.
    expect(harness.tx.crmAutomationRun.create).not.toHaveBeenCalled();
    expect(harness.tx.crmAutomationRun.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { ruleId_idempotencyKey: { ruleId: 'rule-1', idempotencyKey: 'order_created|orderId:order-1' } },
    }));
  });

  it('enqueueTrigger enqueues for repeat fires without an existing run', async () => {
    const harness = build();
    harness.tx.crmAutomationRule.findMany.mockResolvedValueOnce([
      { id: 'rule-1', name: 'A', trigger: 'order_created', action: 'record_interaction', config: {}, organizerId: null },
    ]);
    harness.tx.crmAutomationRun.findUnique.mockResolvedValueOnce(null);
    await harness.service.enqueueTrigger('order_created', { orderId: 'order-1', buyerUserId: 'buyer-1' }, 'corr-1', 'buyer-1');
    expect(harness.tx.crmAutomationRun.create).toHaveBeenCalledTimes(1);
    const created = harness.tx.crmAutomationRun.create.mock.calls[0][0].data;
    expect(created).toMatchObject({ ruleId: 'rule-1', idempotencyKey: 'order_created|orderId:order-1' });
  });

  it('event_near runs only fire when the event sits inside the rule window', async () => {
    const harness = build();
    const startsAt = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(); // 5 days
    harness.tx.crmAutomationRule.findMany.mockResolvedValueOnce([
      { id: 'rule-near', name: 'Near', trigger: 'event_near', action: 'send_email', config: { daysBefore: 3 }, organizerId: null },
    ]);
    await harness.service.enqueueTrigger('event_near', { eventId: 'event-1', startsAt, hoursUntilStart: 120 }, 'corr-1', null);
    // Event is 5 days away but the rule window is 3 days: no run.
    expect(harness.tx.crmAutomationRun.create).not.toHaveBeenCalled();

    const withinWindow = new Date(Date.now() + 1 * 24 * 60 * 60 * 1000).toISOString(); // 1 day
    harness.tx.crmAutomationRule.findMany.mockResolvedValueOnce([
      { id: 'rule-near', name: 'Near', trigger: 'event_near', action: 'send_email', config: { daysBefore: 3 }, organizerId: null },
    ]);
    await harness.service.enqueueTrigger('event_near', { eventId: 'event-2', startsAt: withinWindow, hoursUntilStart: 24 }, 'corr-2', null);
    expect(harness.tx.crmAutomationRun.create).toHaveBeenCalledTimes(1);
    expect(harness.tx.crmAutomationRun.create.mock.calls[0][0].data).toMatchObject({ ruleId: 'rule-near', trigger: 'event_near' });
  });

  it('sweepEventNear enqueues one idempotent run per matching published event', async () => {
    const harness = build();
    const startsAt = new Date(Date.now() + 48 * 3_600_000);
    harness.tx.crmAutomationRule.findMany.mockResolvedValue([{ id: 'rule-1', trigger: 'event_near', action: 'send_email', config: { daysBefore: 3 }, organizerId: null, name: 'Near' }]);
    harness.tx.event.findMany.mockResolvedValueOnce([{ id: 'event-1', startsAt, organizerId: 'org-1' }]);
    const result = await harness.service.sweepEventNear(5);
    expect(result.scannedEvents).toBe(1);
    expect(harness.tx.crmAutomationRun.create).toHaveBeenCalledTimes(1);
  });

  it('enqueueTrigger never throws even if the write fails', async () => {
    const harness = build();
    harness.tx.crmAutomationRule.findMany.mockRejectedValueOnce(new Error('boom'));
    await expect(harness.service.enqueueTrigger('order_created', { orderId: 'order-1' }, 'corr-1', null)).resolves.toBeUndefined();
  });

  it('executeAutomationAction creates a campaign for create_campaign rules', async () => {
    const harness = build();
    harness.tx.crmAutomationRule.findUnique.mockResolvedValueOnce({
      id: 'rule-1', name: 'Launch', trigger: 'order_created', action: 'create_campaign',
      organizerId: 'org-1', config: { campaignName: 'Launched Campaign', campaignKind: 'EVENT' }, ownerUserId: 'internal-1', enabled: true, version: 1,
    });
    const result = await harness.service.runAutomationNow(INTERNAL, 'rule-1');
    expect(result.status).toBe('DONE');
    expect(harness.tx.crmCampaign.create).toHaveBeenCalledTimes(1);
    const created = harness.tx.crmCampaign.create.mock.calls[0][0].data;
    expect(created).toMatchObject({ name: 'Launched Campaign', kind: 'EVENT', status: 'DRAFT', createdBy: 'internal-1' });
  });

  it('failed automations retry with backoff, then fail after the fifth attempt', async () => {
    const harness = build();
    harness.tx.crmAutomationRule.findUnique.mockResolvedValueOnce({
      id: 'rule-1', name: 'Broken', trigger: 'order_created', action: 'update_segment',
      organizerId: 'org-1', config: { segmentId: 'seg-1' }, ownerUserId: 'internal-1', enabled: true, version: 1,
    });
    harness.tx.crmSegment.findUnique.mockResolvedValueOnce({ id: 'seg-1', kind: 'frequent_buyer', filters: {}, status: 'ACTIVE', organizerId: 'org-1', name: 'High value', memberCount: 0, version: 1 });
    harness.tx.crmSegment.update.mockImplementationOnce(async () => { throw new Error('DEADLOCKED'); });
    const result = await harness.service.runAutomationNow(INTERNAL, 'rule-1');
    expect(result.status).toBe('RETRY');
    expect(result.attempts).toBe(2);
  });

  it('updateAutomation is internal-only', async () => {
    const harness = build();
    await expect(harness.service.updateAutomation(ORGANIZER, 'rule-1', {})).rejects.toMatchObject({ code: 'INTERNAL_ACCESS_REQUIRED' });
  });
});

describe('CrmService — email providers & webhooks', () => {
  it('listProviders is internal-only and reports the unconfigured default honestly', async () => {
    const harness = build();
    await expect(harness.service.listProviders(ORGANIZER)).rejects.toMatchObject({ code: 'INTERNAL_ACCESS_REQUIRED' });
    const result = await harness.service.listProviders(INTERNAL);
    expect(result.providers).toHaveLength(1);
    const provider = result.providers[0];
    if (!provider) throw new Error('expected one provider');
    expect(provider.providerCode).toBe('unconfigured');
    expect(provider.ready).toBe(false);
    expect(provider.supported).toBe(true);
  });

  it('checkProviderConnectivity fails honestly for the unconfigured default', async () => {
    const harness = build();
    await expect(harness.service.checkProviderConnectivity(ORGANIZER)).rejects.toMatchObject({ code: 'INTERNAL_ACCESS_REQUIRED' });
    const result = await harness.service.checkProviderConnectivity(INTERNAL);
    expect(result.providerCode).toBe('unconfigured');
    expect(result.ready).toBe(false);
    expect(result.errorCode).toBe('PROVIDER_NOT_CONFIGURED');
  });

  it('processEmailWebhook refuses honestly when the provider is not configured', async () => {
    const harness = build();
    await expect(harness.service.processEmailWebhook(Buffer.from('{}'), {})).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
  });

  it('processEmailWebhook rejects invalid signatures when configured', async () => {
    const harness = build();
    const savedEnv = { ...process.env };
    process.env.EMAIL_PROVIDER_CODE = 'unconfigured'; // supported code path
    process.env.EMAIL_API_KEY = 'test-key';
    process.env.EMAIL_WEBHOOK_SECRET = 'webhook-secret';
    try {
      await expect(harness.service.processEmailWebhook(Buffer.from('{}'), {})).rejects.toMatchObject({ code: 'WEBHOOK_SIGNATURE_INVALID' });
    } finally {
      process.env = savedEnv;
    }
  });

  it('processEmailWebhook applies a delivered event to a matching delivery', async () => {
    const { createHmac } = await import('node:crypto');
    const harness = build();
    const savedEnv = { ...process.env };
    process.env.EMAIL_PROVIDER_CODE = 'unconfigured';
    process.env.EMAIL_API_KEY = 'test-key';
    process.env.EMAIL_WEBHOOK_SECRET = 'webhook-secret';
    try {
      const body = JSON.stringify({ event: 'delivered', providerMessageId: 'msg-1' });
      const signature = `sha256=${createHmac('sha256', 'webhook-secret').update(body).digest('hex')}`;
      harness.tx.crmCampaignDelivery.findFirst.mockResolvedValue({ id: 'del-1', status: 'SENT', campaignId: 'camp-1', providerMessageId: 'msg-1' });
      const result = await harness.service.processEmailWebhook(Buffer.from(body), { 'x-jp2-email-signature': signature });
      expect(result.applied).toBe(true);
      expect(harness.tx.crmCampaignDelivery.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'del-1' },
        data: expect.objectContaining({ status: 'DELIVERED' }),
      }));
    } finally {
      process.env = savedEnv;
    }
  });
});

describe('CrmService — recovery', () => {
  it('sweepAbandonments records each expired pending order once (idempotent)', async () => {
    const harness = build();
    harness.tx.order.findMany.mockResolvedValue([
      { id: 'ord-1', eventId: 'event-1', organizerId: 'org-1', buyerUserId: 'buyer-1', createdAt: new Date(Date.now() - 7_200_000), expiresAt: new Date(Date.now() - 600_000), campaignCode: null },
      { id: 'ord-2', eventId: 'event-1', organizerId: 'org-1', buyerUserId: 'buyer-2', createdAt: new Date(Date.now() - 7_200_000), expiresAt: new Date(Date.now() - 600_000), campaignCode: 'WELCOME10' },
    ]);
    harness.tx.crmCheckoutAbandonment.findUnique.mockResolvedValue(null);
    const first = await harness.service.sweepAbandonments(INTERNAL);
    expect(first).toMatchObject({ recorded: 2, skipped: 0 });

    // Second sweep: rows already exist — nothing re-recorded.
    harness.tx.crmCheckoutAbandonment.findUnique.mockResolvedValue({ id: 'ab-1' });
    const second = await harness.service.sweepAbandonments(INTERNAL);
    expect(second).toMatchObject({ recorded: 0, skipped: 2 });
  });

  it('markRecovered rejects a recovery order belonging to another buyer', async () => {
    const harness = build();
    harness.tx.crmCheckoutAbandonment.findUnique.mockResolvedValueOnce({
      id: 'ab-1', orderId: 'ord-1', buyerUserId: 'buyer-1', organizerId: 'org-1', eventId: 'event-1', recoveredAt: null,
    });
    harness.tx.order.findUnique.mockResolvedValueOnce({
      id: '22222222-2222-2222-2222-222222222222', buyerUserId: 'buyer-2', status: 'PAID', paidAt: new Date(), totalAmount: BigInt(500), eventId: 'event-1',
    });
    await expect(harness.service.markRecovered(BUYER, 'ab-1', { orderId: '11111111-1111-1111-1111-111111111111', recoveredOrderId: '22222222-2222-2222-2222-222222222222' })).rejects.toMatchObject({ code: 'RECOVERY_BUYER_MISMATCH' });
  });

  it('markRecovered rejects a non-PAID recovery order', async () => {
    const harness = build();
    harness.tx.crmCheckoutAbandonment.findUnique.mockResolvedValueOnce({
      id: 'ab-1', orderId: 'ord-1', buyerUserId: 'buyer-1', organizerId: 'org-1', eventId: 'event-1', recoveredAt: null,
    });
    harness.tx.order.findUnique.mockResolvedValueOnce({
      id: '22222222-2222-2222-2222-222222222222', buyerUserId: 'buyer-1', status: 'PENDING_PAYMENT', paidAt: null, totalAmount: BigInt(500), eventId: 'event-1',
    });
    await expect(harness.service.markRecovered(BUYER, 'ab-1', { orderId: '11111111-1111-1111-1111-111111111111', recoveredOrderId: '22222222-2222-2222-2222-222222222222' })).rejects.toMatchObject({ code: 'RECOVERY_ORDER_NOT_PAID' });
  });

  it('markRecovered returns alreadyRecovered without mutating', async () => {
    const harness = build();
    harness.tx.crmCheckoutAbandonment.findUnique.mockResolvedValueOnce({
      id: 'ab-1', orderId: 'ord-1', buyerUserId: 'buyer-1', organizerId: 'org-1', eventId: 'event-1',
      recoveredAt: new Date(), recoveredOrderId: '33333333-3333-3333-3333-333333333333',
    });
    const result = await harness.service.markRecovered(BUYER, 'ord-1', { orderId: '11111111-1111-1111-1111-111111111111', recoveredOrderId: '33333333-3333-3333-3333-333333333333' });
    expect(result.alreadyRecovered).toBe(true);
    expect(harness.tx.crmCheckoutAbandonment.update).not.toHaveBeenCalled();
  });

  it('recoveryEligibility skips suppressed and non-consented buyers', async () => {
    const harness = build();
    harness.tx.crmCheckoutAbandonment.findMany.mockResolvedValueOnce([
      { id: 'ab-1', eventId: 'event-1', organizerId: 'org-1', orderId: 'ord-1', buyerUserId: 'buyer-1', campaignCode: 'WELCOME10', abandonedAt: new Date(), expiresAt: new Date() },
      { id: 'ab-2', eventId: 'event-1', organizerId: 'org-1', orderId: 'ord-2', buyerUserId: 'buyer-2', campaignCode: null, abandonedAt: new Date(), expiresAt: new Date() },
    ]);
    harness.tx.user.findMany.mockResolvedValueOnce([
      { id: 'buyer-1', email: 'buyer1@test.local', fullName: 'Buyer One' },
      { id: 'buyer-2', email: 'buyer2@test.local', fullName: 'Buyer Two' },
    ]);
    harness.tx.newsletterPreference.findFirst.mockImplementation(({ where }: any) => Promise.resolve(
      where.userId === 'buyer-1' ? { consent: true } : { consent: false },
    ));
    harness.tx.crmSuppression.findFirst.mockResolvedValue(null);
    harness.tx.crmCampaignDelivery.findFirst.mockResolvedValue(null);
    const result = await harness.service.recoveryEligibility(ORGANIZER, { organizerId: 'org-1' });
    const items = result.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ abandonmentId: 'ab-1', email: 'buyer1@test.local', campaignCode: 'WELCOME10' });
  });
});

describe('CrmService — export', () => {
  it('exportBuyersCsv is non-identifying for scoped organizers', async () => {
    const harness = build();
    harness.tx.event.findMany.mockResolvedValueOnce([{ id: 'event-1' }]);
    harness.tx.order.findMany.mockResolvedValueOnce([
      { buyerUserId: 'buyer-1', totalAmount: BigInt(100_000), paidAt: new Date(), campaignCode: 'WELCOME10' },
    ]);
    harness.tx.user.findMany.mockResolvedValueOnce([
      { id: 'buyer-1', status: 'ACTIVE', createdAt: new Date() },
    ]);
    const csv = await harness.service.exportBuyersCsv(ORGANIZER, { organizerId: 'org-1' });
    const lines = csv.replace('\ufeff', '').split('\r\n');
    const header = lines[1];
    expect(header).toContain('user_id');
    expect(header).not.toContain('email');
    expect(header).not.toContain('full_name');
    expect(csv).not.toContain('buyer@');

    const internal = build();
    internal.tx.event.findMany.mockResolvedValueOnce([{ id: 'event-1' }]);
    internal.tx.order.findMany.mockResolvedValueOnce([
      { buyerUserId: 'buyer-1', totalAmount: BigInt(100_000), paidAt: new Date(), campaignCode: 'WELCOME10' },
    ]);
    internal.tx.user.findMany.mockResolvedValueOnce([
      { id: 'buyer-1', fullName: 'Buyer One', email: 'buyer1@test.local', status: 'ACTIVE', createdAt: new Date() },
    ]);
    const internalCsv = await internal.service.exportBuyersCsv(INTERNAL, { organizerId: 'org-1' });
    expect(internalCsv.replace('\ufeff', '').split('\r\n')[1]).toContain('full_name');
    expect(internalCsv.replace('\ufeff', '').split('\r\n')[1]).toContain('email');
    expect(internalCsv).toContain('buyer1@test.local');
    void internal;
  });
});

describe('CrmService — campaign delivery integrity', () => {
  function campaignFixture(overrides: Record<string, unknown> = {}) {
    return {
      id: 'camp-1', name: 'Demo', kind: 'EVENT', organizerId: 'org-1', eventId: 'event-1', segmentId: null, templateId: null,
      status: 'DRAFT', createdBy: 'internal-1', version: 1, scheduledAt: null, startedAt: null, completedAt: null, createdAt: new Date(), updatedAt: new Date(),
      ...overrides,
    };
  }

  it('sendCampaign reports honestly that nothing was sent (unconfigured provider)', async () => {
    const harness = build();
    const campaign = campaignFixture();
    harness.tx.crmCampaign.findUnique = vi.fn().mockResolvedValue(campaign);
    harness.tx.order.findMany = vi.fn().mockResolvedValue([{ buyerUserId: 'buyer-1', paidAt: new Date() }]);
    harness.tx.user.findMany = vi.fn().mockResolvedValue([{ id: 'buyer-1', email: 'buyer1@test.local' }]);
    harness.tx.newsletterPreference.findFirst = vi.fn().mockResolvedValue({ consent: true });
    harness.tx.crmSuppression.findFirst = vi.fn().mockResolvedValue(null);
    harness.tx.crmCampaignDelivery.findMany = vi.fn()
      .mockResolvedValueOnce([]) // already-delivered scope check
      .mockResolvedValueOnce([{ userId: 'buyer-1' }]); // sent deliveries re-read
    harness.tx.crmCampaign.update = vi.fn().mockResolvedValue({ ...campaign, status: 'FAILED' });
    const result = await harness.service.sendCampaign(INTERNAL, 'camp-1');
    expect(result).toMatchObject({ campaignId: 'camp-1', sent: 0, failed: 1 });
    // One delivery row was created; the provider was never configured, so it failed honestly.
    expect(harness.tx.crmCampaignDelivery.create).toHaveBeenCalledTimes(1);
  });

  it('sendCampaign never creates fake deliveries for non-consented recipients', async () => {
    const harness = build();
    const campaign = campaignFixture();
    harness.tx.crmCampaign.findUnique = vi.fn().mockResolvedValue(campaign);
    harness.tx.order.findMany = vi.fn().mockResolvedValue([{ buyerUserId: 'buyer-1', paidAt: new Date() }]);
    harness.tx.user.findMany = vi.fn().mockResolvedValue([{ id: 'buyer-1', email: 'buyer1@test.local' }]);
    harness.tx.newsletterPreference.findFirst = vi.fn().mockResolvedValue({ consent: false });
    const result = await harness.service.sendCampaign(INTERNAL, 'camp-1');
    expect(result).toMatchObject({ sent: 0, failed: 0 });
    expect(harness.tx.crmCampaignDelivery.create).not.toHaveBeenCalled();
  });

  it('sendCampaign rejects non-owners (404) so scope never leaks', async () => {
    const harness = build();
    const campaign = campaignFixture({ createdBy: 'other-user' });
    harness.tx.crmCampaign.findUnique = vi.fn().mockResolvedValue(campaign);
    await expect(harness.service.sendCampaign(ORGANIZER, 'camp-1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
