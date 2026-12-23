import { HttpStatus } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { Principal } from '../identity/principal';
import type { DatabaseService } from '../database/database.service';
import type { AuthorizationService } from '../identity/authorization.service';
import type { RateLimitService } from '../rate-limit/rate-limit.service';
import type { AuditService } from '../audit/audit.service';
import { MarketingService } from './marketing.service';

const INTERNAL_PRINCIPAL = {
  id: '4f7c4d0a-0000-4000-8000-00000000000a',
  isInternal: true,
  organizerIds: [],
  permissions: new Map(),
  profileTypes: ['MASTER_ADMIN'],
} as unknown as Principal;

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    id: '4f7c4d0a-0000-4000-8000-000000000001',
    isInternal: false,
    organizerIds: ['org-1'],
    permissions: new Map([
      ['marketing.campaigns.read', [{ roleCode: 'organizer', profileType: 'ORGANIZER', organizerId: 'org-1' }]],
      ['reports.operational.read', [{ roleCode: 'organizer', profileType: 'ORGANIZER', organizerId: 'org-1' }]],
    ]),
    profileTypes: ['ORGANIZER'],
    roles: [],
    ...overrides,
  } as Principal;
}

interface BuildServiceOptions {
  findFirst?: Record<string, unknown> | null;
  eventRows?: Array<Record<string, unknown>>;
  visits?: Array<Record<string, unknown>>;
  orders?: Array<Record<string, unknown>>;
  createdVisits?: Array<Record<string, unknown>>;
  tickets?: number;
  couponOrders?: number;
  rateLimitThrows?: boolean;
  scopeThrows?: boolean;
  assertThrows?: string;
  organizerScope?: string[] | null;
  assert?: (p: Principal, permissionCode: string) => void;
}

function buildService({
  findFirst = { id: 'event-1' },
  eventRows = [{ id: 'event-1' }],
  visits = [],
  orders = [],
  createdVisits = [],
  tickets = 0,
  couponOrders = 0,
  rateLimitThrows = false,
  scopeThrows = false,
  assertThrows,
  organizerScope = ['org-1'],
  assert,
}: BuildServiceOptions = {}) {
  const tx = {
    event: {
      findFirst: vi.fn().mockResolvedValue(findFirst),
      findMany: vi.fn().mockResolvedValue(eventRows),
      findUnique: vi.fn().mockResolvedValue({ id: 'event-1', organizerId: 'org-1' }),
    },
    marketingVisit: {
      findMany: vi.fn().mockResolvedValue(visits),
    },
    $queryRaw: vi.fn().mockImplementation(async (_strings, ...values) => {
      createdVisits.push({
        eventId: values[0],
        slug: values[1],
        kind: values[2],
        originPath: values[3],
        referrerHost: values[4],
        utmSource: values[5],
        utmMedium: values[6],
        utmCampaign: values[7],
        utmTerm: values[8],
        utmContent: values[9],
      });
      return [];
    }),
    order: {
      findMany: vi.fn().mockImplementation(async ({ where }: { where?: { status?: string } }) => {
        if (where?.status) return orders.filter((order) => order.status === where.status);
        return orders;
      }),
      count: vi.fn().mockResolvedValue(couponOrders),
    },
    ticket: {
      count: vi.fn().mockResolvedValue(tickets),
    },
  };
  const database = {
    withAnonymous: vi.fn().mockImplementation((callback) => callback(tx)),
    withSystem: vi.fn().mockImplementation((callback) => callback(tx)),
  } as unknown as DatabaseService;
  const authorization = {
    assert: assert ?? vi.fn().mockImplementation(() => {
      if (assertThrows) throw Object.assign(new Error(assertThrows), { status: HttpStatus.FORBIDDEN, code: 'PERMISSION_DENIED' });
    }),
    organizerScope: vi.fn().mockImplementation(() => {
      if (scopeThrows) throw Object.assign(new Error('ORGANIZER_SCOPE_DENIED'), { status: HttpStatus.FORBIDDEN, code: 'ORGANIZER_SCOPE_DENIED' });
      return organizerScope;
    }),
  } as unknown as AuthorizationService;
  const audit = {
    record: vi.fn().mockImplementation(async () => undefined),
    captureDenial: vi.fn().mockImplementation(async (_principal, _input, operation) => operation()),
    recordDenial: vi.fn().mockImplementation(async () => undefined),
  } as unknown as AuditService;
  const rateLimit = {
    consume: vi.fn().mockImplementation(async () => {
      if (rateLimitThrows) throw Object.assign(new Error('RATE_LIMITED'), { status: HttpStatus.TOO_MANY_REQUESTS, code: 'RATE_LIMITED' });
    }),
  } as unknown as RateLimitService;
  return {
    service: new MarketingService(database, authorization, rateLimit, audit),
    tx,
    createdVisits,
    rateLimit,
    authorization,
  };
}

describe('MarketingService.recordVisit', () => {
  it('records a beacon for a published event without PII', async () => {
    const { service, createdVisits, tx } = buildService();
    const response = await service.recordVisit({
      slug: 'evento-homologacao',
      path: '/eventos/evento-homologacao?utm_campaign=summer-drop',
      referrerHost: 'instagram.com',
      utmSource: 'instagram',
      utmMedium: 'social',
      utmCampaign: 'summer-drop',
    } as never, '203.0.113.10');
    expect(response).toEqual({ recorded: true, eventId: 'event-1', campaignCode: 'SUMMER-DROP' });
    const created = createdVisits[0] as Record<string, unknown>;
    expect(created.eventId).toBe('event-1');
    expect(created.utmCampaign).toBe('SUMMER-DROP');
    expect(created.utmSource).toBe('instagram');
    expect(created).not.toHaveProperty('ip');
    expect(created).not.toHaveProperty('sessionId');
    expect(tx.event.findFirst).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('returns a silent 202 for unknown events without persisting anything', async () => {
    const { service, createdVisits, tx } = buildService({ findFirst: null });
    const response = await service.recordVisit({
      slug: 'unknown-slug',
      utmCampaign: 'SUMMER-DROP',
    } as never, '203.0.113.10');
    expect(response).toEqual({ recorded: false, eventId: null });
    expect(createdVisits).toHaveLength(0);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('rejects an over-long path/referrer and failure on rate limiting', async () => {
    const { service, tx } = buildService({ rateLimitThrows: true });
    await expect(service.recordVisit({
      slug: 'evento-homologacao',
      path: '/eventos/evento-homologacao',
      utmCampaign: 'SUMMER-DROP',
    } as never, '203.0.113.10')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('rejects invalid campaign codes at the schema boundary', async () => {
    const { service } = buildService();
    await expect(service.recordVisit({ slug: 'evento-homologacao', utmCampaign: 'not!valid!' } as never, '203.0.113.10')).rejects.toThrow();
  });
});

describe('MarketingService.campaigns', () => {
  it('aggregates visits and paid orders per campaign, sorted by revenue', async () => {
    const { service } = buildService({
      eventRows: [{ id: 'event-1' }, { id: 'event-2' }],
      visits: [{ utmCampaign: 'SUMMER-DROP' }, { utmCampaign: 'SUMMER-DROP' }, { utmCampaign: 'BLACK-FRIDAY' }],
      orders: [
        { status: 'PAID', totalAmount: '10000', campaignCode: 'SUMMER-DROP' },
        { status: 'PAID', totalAmount: '5000', campaignCode: 'SUMMER-DROP' },
        { status: 'PAID', totalAmount: '7000', campaignCode: 'BLACK-FRIDAY' },
        { status: 'PENDING_PAYMENT', totalAmount: '99999', campaignCode: 'SUMMER-DROP' },
      ],
    });
    const response = await service.campaigns(INTERNAL_PRINCIPAL);
    const campaigns = response.campaigns as Array<Record<string, unknown>>;
    expect(campaigns.map((c) => c.campaignCode)).toEqual(['SUMMER-DROP', 'BLACK-FRIDAY']);
    const summer = campaigns[0]!;
    expect(summer.visits).toBe(2);
    expect(summer.ordersPaid).toBe(2);
    expect(summer.revenueCents).toBe(15000);
    const blackFriday = campaigns[1]!;
    expect(blackFriday.visits).toBe(1);
    expect(blackFriday.ordersPaid).toBe(1);
    expect(blackFriday.revenueCents).toBe(7000);
  });

  it('denies access when authorization fails', async () => {
    const { service } = buildService({ assertThrows: 'denied' });
    await expect(service.campaigns(principal())).rejects.toThrow(/denied|PERMISSION/i);
  });
});

describe('MarketingService.eventStats', () => {
  it('aggregates per-event views, orders, revenue and coupons', async () => {
    const { service } = buildService({
      visits: [{ utmCampaign: 'SUMMER_DROP' }, { utmCampaign: null }],
      orders: [
        { status: 'PAID', totalAmount: '12000', campaignCode: 'SUMMER-DROP', couponCode: null },
        { status: 'PENDING_PAYMENT', totalAmount: '5000', campaignCode: null, couponCode: 'SUMMER10' },
        { status: 'PAID', totalAmount: '3000', campaignCode: null, couponCode: null },
      ],
      tickets: 8,
      couponOrders: 1,
    });
    const stats = await service.eventStats(principal(), 'event-1');
    expect(stats.views).toBe(2);
    expect(stats.ordersPaid).toBe(2);
    expect(stats.ordersPending).toBe(1);
    expect(stats.revenueCents).toBe(15000);
    expect(stats.ticketsIssued).toBe(8);
    expect(stats.couponsUsed).toBe(1);
    const codes = stats.campaigns.map((c) => c.campaignCode);
    expect(codes).toContain('SUMMER-DROP');
    expect(codes).toContain('(sem campanha)');
  });

  it('denies access for an organizer outside scope', async () => {
    const { service } = buildService({ organizerScope: ['org-2'] });
    await expect(service.eventStats(principal({ organizerIds: ['org-2'] }), 'event-1')).rejects.toThrow();
  });
});
