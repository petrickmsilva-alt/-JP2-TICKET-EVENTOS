import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelPayout, createPayout, getBalance, getEventFinanceReport, listPayouts } from './finance';

afterEach(() => { vi.unstubAllGlobals(); });

function stubFetch(payload: unknown, status = 200) {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(payload), { status }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('document', { cookie: 'jp2_csrf=test-csrf-token' });
  return fetchMock;
}

describe('finance API client', () => {
  it('builds the balance URL with an organizerId', async () => {
    const fetchMock = stubFetch({ organizerId: 'org-1', grossCents: 0, refundedCents: 0, platformFeesCents: 0, pspFeesCents: 0, netAccruedCents: 0, requestedOrProcessingCents: 0, availableCents: 0, pendingCents: 0, blockedCents: 0, refundsCompleted: 0, payoutsRequested: 0, payoutsPaid: 0 });
    await getBalance('3f7c4d0a-0000-4000-8000-000000000011');
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/finance/balance?organizerId=3f7c4d0a-0000-4000-8000-000000000011');
  });

  it('omits the query for the self-scoped balance', async () => {
    const fetchMock = stubFetch({ organizerId: 'org-1', grossCents: 0, refundedCents: 0, platformFeesCents: 0, pspFeesCents: 0, netAccruedCents: 0, requestedOrProcessingCents: 0, availableCents: 0, pendingCents: 0, blockedCents: 0, refundsCompleted: 0, payoutsRequested: 0, payoutsPaid: 0 });
    await getBalance();
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/finance/balance');
  });

  it('builds the payouts list query', async () => {
    const fetchMock = stubFetch({ items: [] });
    await listPayouts({ organizerId: 'org-1', status: 'REQUESTED', limit: 10 });
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/finance/payouts?organizerId=org-1&status=REQUESTED&limit=10');
  });

  it('builds the event report URL', async () => {
    const fetchMock = stubFetch({ eventId: 'event-1', eventTitle: 'Festa', grossCents: 0, platformFeesCents: 0, pspFeesCents: 0, netAccruedCents: 0, refundedCents: 0, ordersTotal: 0, ordersPaid: 0, ordersPending: 0 });
    await getEventFinanceReport('3f7c4d0a-0000-4000-8000-000000000011');
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/finance/events/3f7c4d0a-0000-4000-8000-000000000011/report');
  });

  it('posts the payout request with CSRF and idempotency headers', async () => {
    const fetchMock = stubFetch({ id: 'payout-1', status: 'REQUESTED', organizerId: 'org-1' });
    await createPayout({ amountCents: 4_000, reason: 'Repasse mensal', organizerId: 'org-1' }, 'idem-key-1');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/finance/payouts');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('x-csrf-token')).toBe('test-csrf-token');
    expect(new Headers(init?.headers).get('idempotency-key')).toBe('idem-key-1');
    expect(init?.body).toBe(JSON.stringify({ amountCents: 4_000, reason: 'Repasse mensal', organizerId: 'org-1' }));
  });

  it('cancels a pending payout with the idempotency header', async () => {
    const fetchMock = stubFetch({ id: 'payout-1', status: 'CANCELLED' });
    await cancelPayout('payout-1', 'idem-key-2');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/finance/payouts/payout-1/cancel');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('idempotency-key')).toBe('idem-key-2');
    expect(init?.body).toBe('{}');
  });
});
