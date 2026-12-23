import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, inject } from 'vitest';
import { createDatabaseClient, type PrismaClient } from '@jp2/database';
import { totp } from '../dist/identity/totp';
import { createTestApplication } from './app';
import { HttpClient } from './http-client';
import { resetRateLimitBuckets } from './rate-limit-reset';

let app: INestApplication;
let admin: PrismaClient;
let baseUrl: string;
let adminUrl: string;

beforeEach(async () => {
  await resetRateLimitBuckets(admin);
  // Other suites share the embedded database and may have left ACTIVE MFA
  // enrollments for these seeded accounts — start each test with a clean slate.
  for (const email of ['master@jp2.local', 'approver@jp2.local', 'publisher@jp2.local']) {
    await resetMfaState(email);
  }
});

afterEach(async () => {
  for (const email of ['master@jp2.local', 'approver@jp2.local', 'publisher@jp2.local']) {
    await resetMfaState(email);
  }
});

async function resetMfaState(email: string) {
  const user = await admin.user.findUniqueOrThrow({ where: { emailNormalized: email } });
  const now = new Date();
  await admin.user.update({ where: { id: user.id }, data: { mfaEnabled: false } });
  await admin.mfaEnrollment.updateMany({
    where: { userId: user.id, status: 'ACTIVE', revokedAt: null },
    data: { status: 'REVOKED', revokedAt: now },
  });
}

beforeAll(async () => {
  const env = inject('databaseEnv');
  adminUrl = env.adminUrl;
  admin = createDatabaseClient(adminUrl);
  const testApp = await createTestApplication(env.runtimeUrl);
  app = testApp.app;
  baseUrl = testApp.baseUrl;
});

afterAll(async () => {
  await app?.close();
  await admin?.$disconnect();
});

async function login(client: HttpClient, email: string, password: string) {
  const response = await client.request('POST', '/auth/login', { email, password });
  expect(response.status).toBe(200);
  return response.body;
}

async function enroll(client: HttpClient) {
  const enrollment = await client.mutation('POST', '/auth/mfa/enroll');
  expect(enrollment.status).toBe(201);
  const secret = new URL(enrollment.body.provisioningUri).searchParams.get('secret')!;
  const confirmed = await client.mutation('POST', '/auth/mfa/confirm', { code: totp(secret) });
  expect(confirmed.status).toBe(201);
}

function eventInput(organizerId: string, title: string, slug: string) {
  return {
    organizerId, categoryCode: 'GENERAL', title, slug,
    description: 'Evento sintético de vitrine pública', startsAt: '2027-06-01T20:00:00Z',
    endsAt: '2027-06-01T23:00:00Z', salesStartsAt: '2026-12-01T12:00:00Z',
    salesEndsAt: '2027-06-01T19:00:00Z', timezone: 'America/Sao_Paulo', currencyCode: 'BRL',
    venue: {
      name: 'Local de Desenvolvimento', addressSnapshot: { synthetic: true }, city: 'Goiânia', state: 'GO',
      countryCode: 'BR', capacityTotal: 100, timezone: 'America/Sao_Paulo',
    },
    sectors: [{
      name: 'Geral', description: 'Setor de desenvolvimento', capacity: 100, sortOrder: 0,
      ticketTypes: [{
        name: 'Inteira', description: 'Tipo de desenvolvimento', basePriceCents: 5_000,
        minQuantityPerOrder: 1, maxQuantityPerOrder: 10, transferable: false,
        batches: [{
          name: 'Lote único', priceCents: 5_000, totalQuantity: 100,
          salesStartsAt: '2026-12-01T12:00:00Z', salesEndsAt: '2027-06-01T19:00:00Z',
        }],
      }],
    }],
  };
}

function key(prefix: string) { return `${prefix}-${randomUUID()}`; }

async function publishEvent(master: HttpClient, organizerId: string, slug: string) {
  const input = eventInput(organizerId, 'Evento Vitrine', slug);
  const created = await master.mutation('POST', '/events', input, key('create'));
  expect(created.status).toBe(201);
  const eventId = created.body.id;
  const submitted = await master.mutation('POST', `/events/${eventId}/submit`, {
    revision: 1, version: 1, note: 'Submissão sintética',
  }, key('submit'));
  expect(submitted.status).toBe(200);
  const approver = new HttpClient(baseUrl);
  await login(approver, 'approver@jp2.local', 'JP2-Approver-Dev-2026!');
  await enroll(approver);
  const approved = await approver.mutation('POST', `/events/${eventId}/approve`, {
    revision: 1, version: 2, note: 'Aprovação independente',
  }, key('approve'));
  expect(approved.status).toBe(200);
  const published = await master.mutation('POST', `/events/${eventId}/publish`, {
    revision: 1, version: 3,
  }, key('publish'));
  expect(published.status).toBe(200);
  expect(published.body.status).toBe('PUBLISHED');
  return eventId;
}

describe('Fluxo I — Vitrine pública', () => {
  it('publishes an event and exercises marketplace, favorites, newsletter and featured admin', async () => {
    const master = new HttpClient(baseUrl);
    await login(master, 'master@jp2.local', 'JP2-Master-Dev-2026!');
    await enroll(master);

    // Find an APPROVED organizer
    const organizerList = await master.request('GET', '/organizers?limit=100');
    const organizerA = organizerList.body.items.find((item: any) => item.tradeName === 'Org A de Desenvolvimento');
    expect(organizerA).toBeDefined();

    const slug = `evento-vitrine-${randomUUID().slice(0, 8)}`;
    const eventId = await publishEvent(master, organizerA.id, slug);

    // --- Public marketplace reads
    const anonymous = new HttpClient(baseUrl);

    const catalog = await anonymous.request('GET', `/public/marketplace/events?q=Vitrine`);
    expect(catalog.status).toBe(200);
    expect(catalog.body.items.some((item: any) => item.slug === slug)).toBe(true);
    expect(catalog.body.total).toBeGreaterThanOrEqual(1);
    const summary = catalog.body.items.find((item: any) => item.slug === slug);
    expect(summary.salePhase).toBe('selling');
    expect(summary.availableQuantity).toBeGreaterThan(0);
    expect(summary.minPriceCents).toBe(5_000);
    expect(summary.organizer.name).toContain(organizerA.tradeName);

    const filtered = await anonymous.request('GET', `/public/marketplace/events?city=Goi%C3%A2nia&sort=date`);
    expect(filtered.status).toBe(200);
    expect(filtered.body.items.every((item: any) => item.venue.city === 'Goiânia')).toBe(true);

    const freeOnly = await anonymous.request('GET', `/public/marketplace/events?freeOnly=true`);
    expect(freeOnly.status).toBe(200);
    expect(freeOnly.body.items.every((item: any) => item.free)).toBe(true);

    const categories = await anonymous.request('GET', '/public/marketplace/categories');
    expect(categories.status).toBe(200);
    expect(categories.body.items.find((item: any) => item.code === 'GENERAL')).toBeDefined();

    const cities = await anonymous.request('GET', '/public/marketplace/cities?limit=10');
    expect(cities.status).toBe(200);
    expect(cities.body.items.some((item: any) => item.city === 'Goiânia')).toBe(true);

    const featured = await anonymous.request('GET', '/public/marketplace/events/featured');
    expect(featured.status).toBe(200);
    expect(Array.isArray(featured.body.items)).toBe(true);

    const organizerPage = await anonymous.request('GET', `/public/marketplace/organizers/${organizerA.id}`);
    expect(organizerPage.status).toBe(200);
    expect(organizerPage.body.id).toBe(organizerA.id);
    expect(organizerPage.body.publishedEventsCount).toBeGreaterThanOrEqual(1);
    expect(organizerPage.body.events.some((item: any) => item.slug === slug)).toBe(true);

    const organizer404 = await anonymous.request('GET', `/public/marketplace/organizers/${randomUUID()}`);
    expect(organizer404.status).toBe(404);

    // --- Beacon de conversão (visit/share/checkout_start/search)
    const beaconVisit = await anonymous.request('POST', '/public/marketing/visits', {
      slug, kind: 'visit', path: `/eventos/${slug}`, referrerHost: 'instagram.com',
      utmSource: 'instagram', utmMedium: 'social', utmCampaign: 'summer-drop',
    });
    expect(beaconVisit.status).toBe(202);
    expect(beaconVisit.body.recorded).toBe(true);
    const beaconShare = await anonymous.request('POST', '/public/marketing/visits', { slug, kind: 'share' });
    expect(beaconShare.status).toBe(202);
    expect(beaconShare.body.recorded).toBe(true);
    const beaconUnknown = await anonymous.request('POST', '/public/marketing/visits', { slug: `unknown-${randomUUID().slice(0, 8)}`, kind: 'search' });
    expect(beaconUnknown.status).toBe(202);
    expect(beaconUnknown.body.recorded).toBe(false);
    const visitCount = await admin.marketingVisit.count({ where: { slug, kind: 'visit' } });
    expect(visitCount).toBeGreaterThanOrEqual(1);

    // --- Newsletter (anonymous subscribe + unsubscribe, neutral response)
    const email = `vitrine-${randomUUID().slice(0, 8)}@example.com`;
    const subscribe = await anonymous.request('POST', '/marketplace/newsletter/subscribe', {
      email, consent: true, consentVersion: '2026-12',
    });
    expect(subscribe.status).toBe(200);
    expect(subscribe.body.subscribed).toBe(true);
    const preference = await admin.newsletterPreference.findUnique({ where: { email } });
    expect(preference?.consent).toBe(true);

    const unsubscribe = await anonymous.request('POST', '/marketplace/newsletter/unsubscribe', { email });
    expect(unsubscribe.status).toBe(200);
    const afterUnsubscribe = await admin.newsletterPreference.findUnique({ where: { email } });
    expect(afterUnsubscribe?.consent).toBe(false);

    // The unsubscribe must also record a CRM suppression so the address can never
    // be delivered to — best-effort but asserted here; it must be a real record.
    const suppression = await admin.crmSuppression.findFirst({ where: { email } });
    expect(suppression).not.toBeNull();
    expect(suppression?.reason).toBe('unsubscribed');
    expect(suppression?.source).toBe('newsletter');

    // --- Favorites (authenticated buyer/publisher)
    const buyer = new HttpClient(baseUrl);
    await login(buyer, 'publisher@jp2.local', 'JP2-Publisher-Dev-2026!');
    await enroll(buyer);
    const favorite = await buyer.mutation('POST', '/marketplace/favorites', { eventId }, key('favorite'));
    expect(favorite.status).toBe(201);
    expect(favorite.body.favorited).toBe(true);
    const favorites = await buyer.request('GET', '/marketplace/favorites');
    expect(favorites.status).toBe(200);
    expect(favorites.body.items.some((item: any) => item.id === eventId)).toBe(true);
    const removed = await buyer.mutation('DELETE', `/marketplace/favorites/${eventId}`);
    expect(removed.status).toBe(200);
    const after = await buyer.request('GET', '/marketplace/favorites');
    expect(after.body.items.some((item: any) => item.id === eventId)).toBe(false);

    // --- Featured admin (master, MFA-verified)
    const pin = await master.mutation('POST', `/marketing/featured/${eventId}`, { enabled: true, order: 0 }, key('featured'));
    expect(pin.status).toBe(200);
    expect(pin.body.isFeatured).toBe(true);
    const featuredAfter = await anonymous.request('GET', '/public/marketplace/events/featured');
    expect(featuredAfter.body.items.some((item: any) => item.id === eventId)).toBe(true);
    const adminList = await master.request('GET', '/marketing/featured');
    expect(adminList.status).toBe(200);
    expect(adminList.body.items.some((item: any) => item.id === eventId)).toBe(true);
    const unpin = await master.mutation('POST', `/marketing/featured/${eventId}`, { enabled: false }, key('unpin'));
    expect(unpin.status).toBe(200);
    expect(unpin.body.isFeatured).toBe(false);
  });
});
