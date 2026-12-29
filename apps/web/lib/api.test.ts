import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiFetch, csrfFromCookie } from './api';

afterEach(() => { vi.unstubAllGlobals(); });

describe('same-origin API client', () => {
  it('reads only the CSRF cookie', () => {
    expect(csrfFromCookie('other=value; jp2_csrf=abc_DEF-123; theme=dark')).toBe('abc_DEF-123');
    expect(csrfFromCookie('jp2_session=secret')).toBeUndefined();
    expect(csrfFromCookie('jp2_csrf=')).toBeUndefined();
  });

  it('uses a relative URL, same-origin cookies and CSRF on mutations', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('document', { cookie: 'jp2_csrf=test-csrf-token' });
    await expect(apiFetch<{ ok: boolean }>('/auth/session/refresh', { method: 'POST', body: {} })).resolves.toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/auth/session/refresh');
    expect(url).not.toContain('localhost');
    expect(init?.credentials).toBe('same-origin');
    expect(new Headers(init?.headers).get('x-csrf-token')).toBe('test-csrf-token');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(init?.body).toBe('{}');
  });

  it('maps RFC 7807 failures and preserves the correlation ID', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      status: 403, code: 'SELF_APPROVAL_DENIED', detail: 'Independent approval required', correlationId: 'corr-1',
    }), { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('document', { cookie: 'jp2_csrf=test-csrf-token' });
    const promise = apiFetch('/events/id/approve', { method: 'POST', body: {} });
    await expect(promise).rejects.toMatchObject({
      name: 'ApiError', problem: { status: 403, code: 'SELF_APPROVAL_DENIED', correlationId: 'corr-1' },
    });
    await promise.catch((error: unknown) => {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).problem.detail).toBe('Independent approval required');
    });
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get('x-csrf-token')).toBe('test-csrf-token');
  });

  it('omits CSRF for GET and handles 204 without JSON parsing', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('document', { cookie: 'jp2_csrf=test-csrf-token' });
    await expect(apiFetch<void>('/auth/logout')).resolves.toBeUndefined();
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get('x-csrf-token')).toBeNull();
  });

  it('rejects HTTP 200 with an unparseable body as INVALID_RESPONSE — never null', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 200 })));
    vi.stubGlobal('document', { cookie: '' });
    const promise = apiFetch('/finance/summary');
    await expect(promise).rejects.toMatchObject({
      name: 'ApiError',
      problem: { code: 'INVALID_RESPONSE', status: 200 },
    });
    await promise.catch((error: unknown) => {
      expect(error).toBeInstanceOf(ApiError);
    });
  });

  it('rejects HTTP 200 with a null JSON payload — not a valid empty result', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('null', { status: 200 })));
    vi.stubGlobal('document', { cookie: '' });
    await expect(apiFetch('/events?limit=100')).rejects.toMatchObject({
      name: 'ApiError',
      problem: { code: 'INVALID_RESPONSE' },
    });
  });

  it('rejects HTTP 200 with a bare JSON string payload', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('"texto"', { status: 200 })));
    vi.stubGlobal('document', { cookie: '' });
    await expect(apiFetch('/events?limit=100')).rejects.toMatchObject({
      name: 'ApiError',
      problem: { code: 'INVALID_RESPONSE' },
    });
  });

  it('still returns bare array payloads (audit log style) as ready', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[{"id":"x","action":"created"}]', { status: 200 })));
    vi.stubGlobal('document', { cookie: '' });
    await expect(apiFetch<Array<{ id: string; action: string }>>('/audit?limit=50')).resolves.toEqual([{ id: 'x', action: 'created' }]);
  });

  it('rejects absolute and protocol-relative paths', async () => {
    await expect(apiFetch('https://example.com/steal')).rejects.toThrow('API path must be relative');
    await expect(apiFetch('//example.com/steal')).rejects.toThrow('API path must be relative');
  });
});
