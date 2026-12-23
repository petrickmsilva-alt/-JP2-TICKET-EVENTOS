import { afterEach, describe, expect, it, vi } from 'vitest';
import { listCheckinLogs, validateCheckin, checkinStats } from './checkin';

afterEach(() => { vi.unstubAllGlobals(); });

function stubFetch(payload: unknown, status = 200) {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(payload), { status }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('document', { cookie: 'jp2_csrf=test-csrf-token' });
  return fetchMock;
}

describe('checkin API client', () => {
  it('posts the credential to /checkin/validate with CSRF', async () => {
    const fetchMock = stubFetch({ outcome: 'SUCCESS', detailCode: null, ticketId: 't-1', correlationId: 'corr-1' });
    await expect(validateCheckin('a'.repeat(43))).resolves.toMatchObject({ outcome: 'SUCCESS', ticketId: 't-1' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/checkin/validate');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('x-csrf-token')).toBe('test-csrf-token');
    expect(init?.body).toBe(JSON.stringify({ credential: 'a'.repeat(43) }));
  });

  it('builds the logs query with eventId and limit', async () => {
    const fetchMock = stubFetch({ data: [] });
    await listCheckinLogs({ eventId: '3f7c4d0a-0000-4000-8000-000000000011', limit: 20 });
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/checkin/logs?eventId=3f7c4d0a-0000-4000-8000-000000000011&limit=20');
  });

  it('builds the stats URL for a given event', async () => {
    const fetchMock = stubFetch({ eventId: 'event-1', eventTitle: 'Festa', total: 0, success: 0, duplicate: 0, blocked: 0, invalid: 0, distinctTickets: 0, lastSuccessAt: null });
    await checkinStats('3f7c4d0a-0000-4000-8000-000000000011');
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/checkin/stats?eventId=3f7c4d0a-0000-4000-8000-000000000011');
  });

  it('propagates a 403 problem without leaking the credential', async () => {
    stubFetch({ status: 403, code: 'MFA_REQUIRED', detail: 'A verified MFA session is required', correlationId: 'corr-9' }, 403);
    await expect(validateCheckin('b'.repeat(43))).rejects.toMatchObject({ problem: { code: 'MFA_REQUIRED', status: 403 } });
  });
});
