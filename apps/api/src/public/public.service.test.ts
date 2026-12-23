import { describe, expect, it, vi } from 'vitest';
import { HttpStatus } from '@nestjs/common';
import type { DatabaseService } from '../database/database.service';
import type { Principal } from '../identity/principal';
import { PublicMarketplaceService } from './public.service';

const NOW = new Date();
const PAST = new Date(NOW.getTime() - 3_600_000);
const FUTURE = new Date(NOW.getTime() + 3_600_000);

function makeRawRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'event-1',
    title: 'Festival Teste',
    slug: 'festival-teste',
    description: 'Evento sintético',
    age_rating: null,
    starts_at: FUTURE,
    ends_at: null,
    sales_starts_at: NOW,
    sales_ends_at: null,
    timezone: 'America/Sao_Paulo',
    currency_code: 'BRL',
    is_fictitious: false,
    is_featured: false,
    featured_order: null,
    category_code: 'SHOW',
    category_name: 'Shows',
    venue_name: 'Arena Teste',
    venue_city: 'Goiânia',
    venue_state: 'GO',
    venue_country_code: 'BR',
    venue_timezone: 'America/Sao_Paulo',
    organizer_id: 'org-1',
    organizer_legal_name: 'Organização Teste Ltda',
    organizer_trade_name: 'Organização Teste',
    organizer_is_fictitious: false,
    min_price_cents: 5_000,
    max_price_cents: 10_000,
    available_quantity: 25,
    visits: 10,
    ...overrides,
  };
}

function buildService({ listRows = [], count = 0, organizerRows = [], organizerEvents = [] }: { listRows?: unknown[]; count?: number; organizerRows?: unknown[]; organizerEvents?: unknown[] } = {}) {
  const captured: unknown[][] = [];
  const tx = {
    $queryRawUnsafe: vi.fn((sql: string, ...params: unknown[]) => {
      if (sql.includes('published_count')) return Promise.resolve(organizerRows);
      if (sql.includes('SELECT COUNT(*) AS total')) {
        captured.push(params);
        return Promise.resolve([{ total: count }]);
      }
      if (sql.includes('SELECT v.city')) return Promise.resolve([{ city: 'Goiânia', state: 'GO', eventCount: 5 }]);
      if (sql.includes('SELECT c.code')) return Promise.resolve([{ code: 'SHOW', name: 'Shows', eventCount: 3 }]);
      captured.push(params);
      const isOrganizerEvents = /SELECT_COLUMNS|FROM events e/.test(sql) && sql.includes('LIMIT') && params[0] && String(params[0]).startsWith('11111111');
      return Promise.resolve(isOrganizerEvents ? organizerEvents : listRows);
    }),
    $queryRaw: vi.fn().mockResolvedValue([]),
    newsletterPreference: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    marketplaceFavorite: {
      upsert: vi.fn().mockResolvedValue({}),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    event: {
      findFirst: vi.fn().mockResolvedValue({ id: 'event-1', title: 'Festival Teste', slug: 'festival-teste' }),
      findUnique: vi.fn().mockResolvedValue({ id: 'event-1', title: 'Festival Teste', slug: 'festival-teste' }),
    },
  };
  const database = {
    withSystem: vi.fn().mockImplementation((callback) => callback(tx)),
    withAnonymous: vi.fn().mockImplementation((callback) => callback(tx)),
    withPrincipal: vi.fn().mockImplementation((_principal, callback) => callback(tx)),
  } as unknown as DatabaseService;
  const crm = {
    recordNewsletterSuppression: vi.fn().mockResolvedValue(undefined),
    enqueueTrigger: vi.fn().mockResolvedValue(undefined),
  } as unknown as import('../crm/crm.service').CrmService;
  return { service: new PublicMarketplaceService(database, crm), tx, captured, crm };
}

describe('PublicMarketplaceService', () => {
  it('lists published events as public summaries', async () => {
    const { service } = buildService({ listRows: [makeRawRow()], count: 1 });
    const result = await service.list({ sort: 'date', limit: 24 } as never);
    expect(result.total).toBe(1);
    const item = (result.items as Array<Record<string, unknown>>)[0]!;
    expect(item).toMatchObject({ slug: 'festival-teste', title: 'Festival Teste', minPriceCents: 5_000, maxPriceCents: 10_000, salePhase: 'selling', free: false });
    expect(item.organizer).toMatchObject({ id: 'org-1' });
    expect(item.venue).toMatchObject({ city: 'Goiânia', state: 'GO' });
  });

  it('computes pre_sale, sold_out, and closed phases', async () => {
    const { service } = buildService({
      listRows: [makeRawRow({ sales_starts_at: FUTURE }), makeRawRow({ id: 'event-2', slug: 'sold-out', available_quantity: 0 }), makeRawRow({ id: 'event-3', slug: 'closed', sales_ends_at: PAST })],
      count: 3,
    });
    const result = await service.list({ sort: 'date', limit: 24 } as never);
    const phases = (result.items as Array<Record<string, unknown>>).map((item) => item.salePhase);
    expect(phases).toEqual(['pre_sale', 'sold_out', 'closed']);
  });

  it('reports free events with zero price', async () => {
    const { service } = buildService({ listRows: [makeRawRow({ min_price_cents: 0, max_price_cents: 0 })], count: 1 });
    const result = await service.list({ freeOnly: true, sort: 'date', limit: 24 } as never);
    expect((result.items as Array<Record<string, unknown>>)[0]!.free).toBe(true);
  });

  it('organizes featured rows ordered by featured order', async () => {
    const { service } = buildService({ listRows: [makeRawRow({ is_featured: true, featured_order: 1 })] });
    const result = await service.featured();
    expect(result.total).toBe(1);
    expect((result.items as Array<Record<string, unknown>>)[0]!.isFeatured).toBe(true);
  });

  it('rejects invalid organizer ids with 404', async () => {
    const { service } = buildService();
    await expect(service.organizer('not-a-uuid')).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND });
  });

  it('returns 404 for unknown organizer', async () => {
    const { service } = buildService({ organizerRows: [] });
    await expect(service.organizer('11111111-1111-1111-1111-111111111111')).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND });
  });

  it('maps published organizer summaries with events', async () => {
    const { service } = buildService({
      organizerRows: [{ id: 'org-1', legal_name: 'Organização Teste Ltda', trade_name: 'Organização Teste', is_fictitious: false, published_count: 4, upcoming_count: 2 }],
      organizerEvents: [makeRawRow()],
    });
    const result = await service.organizer('11111111-1111-1111-1111-111111111111');
    expect(result).toMatchObject({ id: 'org-1', publishedEventsCount: 4, upcomingEventsCount: 2 });
    expect((result.events as Array<Record<string, unknown>>).length).toBe(1);
  });

  it('subscribes a newsletter email anonymously via raw INSERT (RLS hides the row from RETURNING)', async () => {
    const { service, tx } = buildService();
    await service.subscribeNewsletter(null, { email: 'People@Example.com', consent: true, consentVersion: '2026-12' }, 'corr');
    // Anonymous writes must bypass RETURNING-based create (the SELECT policy
    // would not see the row and RLS would reject the INSERT).
    const call = (tx.$queryRaw as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { raw: Array<string> };
    expect(call.raw[0]).toContain('newsletter_preferences');
    expect(tx.newsletterPreference.create).not.toHaveBeenCalled();
    expect(tx.newsletterPreference.findFirst).not.toHaveBeenCalled();
  });

  it('links the newsletter row to the authenticated principal when present', async () => {
    const { service, tx } = buildService();
    const principal = { id: 'user-1', isInternal: false, organizerIds: [] } as unknown as Principal;
    await service.subscribeNewsletter(principal, { email: 'owner@example.com', consent: true, consentVersion: '2026-12' }, 'corr');
    const call = (tx.newsletterPreference.create as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { data: { userId: string | null; email: string } };
    expect(call.data.userId).toBe('user-1');
    expect(call.data.email).toBe('owner@example.com');
  });

  it('updates an existing owner-visible newsletter row in place', async () => {
    const { service, tx } = buildService();
    (tx.newsletterPreference.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ id: 'row-9' });
    const principal = { id: 'user-1', isInternal: false, organizerIds: [] } as unknown as Principal;
    await service.subscribeNewsletter(principal, { email: 'owner@example.com', consent: true, consentVersion: '2026-12' }, 'corr');
    expect(tx.newsletterPreference.create).not.toHaveBeenCalled();
    const call = (tx.newsletterPreference.update as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { where: { id: string }; data: { consent: boolean; userId?: string } };
    expect(call.where.id).toBe('row-9');
    expect(call.data.consent).toBe(true);
    expect(call.data.userId).toBe('user-1');
  });

  it('swallows unique conflicts silently when subscribing', async () => {
    const { service, tx } = buildService();
    (tx.$queryRaw as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('duplicate key value violates unique constraint "newsletter_preferences_email_key"'));
    await expect(service.subscribeNewsletter(null, { email: 'dupe@example.com', consent: true, consentVersion: '2026-12' }, 'corr')).resolves.toEqual({ subscribed: true, unsubscribed: false });
  });

  it('unsubscribes anonymously and never confirms email existence', async () => {
    const { service, tx } = buildService();
    const response = await service.unsubscribeNewsletter('someone@example.com');
    expect(response).toEqual({ unsubscribed: true });
    expect(tx.newsletterPreference.updateMany).toHaveBeenCalledWith({
      where: { email: 'someone@example.com' },
      data: { consent: false },
    });
  });

  it('upserts favorites idempotently and lists them', async () => {
    const { service, tx } = buildService();
    const principal = { id: 'user-9', organizerIds: [] } as unknown as Principal;
    const response = await service.addFavorite(principal, 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee');
    expect(response.favorited).toBe(true);
    expect(tx.marketplaceFavorite.upsert).toHaveBeenCalledTimes(1);
    const call = (tx.marketplaceFavorite.upsert as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { where: { userId_eventId: { userId: string; eventId: string } } };
    expect(call.where.userId_eventId.userId).toBe('user-9');
  });

  it('rejects favorites for unpublished events with 404', async () => {
    const { service, tx } = buildService();
    (tx.event.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    const principal = { id: 'user-9' } as unknown as Principal;
    await expect(service.addFavorite(principal, 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee')).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND });
  });
});
