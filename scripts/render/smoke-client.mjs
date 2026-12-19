export class SmokeClient {
  constructor(baseUrl, origin) {
    this.baseUrl = baseUrl.replace(/\/$/u, '');
    this.origin = origin;
    this.cookies = new Map();
    this.lastSetCookie = [];
  }

  async request(method, path, body, headers = {}) {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    this.lastSetCookie = response.headers.getSetCookie();
    for (const value of this.lastSetCookie) {
      const pair = value.split(';', 1)[0];
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator);
      const cookieValue = pair.slice(separator + 1);
      if (!cookieValue || /max-age=0/iu.test(value)) this.cookies.delete(name);
      else this.cookies.set(name, cookieValue);
    }
    const text = await response.text();
    let payload = null;
    if (text) {
      try { payload = JSON.parse(text); } catch { payload = text; }
    }
    return { status: response.status, body: payload, headers: response.headers };
  }

  async mutation(method, path, body = {}, idempotencyKey) {
    const csrf = this.cookies.get('jp2_csrf');
    return this.request(method, path, body, {
      ...(this.origin ? { origin: this.origin } : {}),
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    });
  }

  cookie(name) {
    return this.cookies.get(name);
  }
}

export function expectStatus(response, expected, code) {
  if (response.status !== expected || (code && response.body?.code !== code)) {
    const detail = response.body && typeof response.body === 'object'
      ? `${response.body.code ?? 'UNKNOWN'}: ${response.body.detail ?? 'unexpected response'}`
      : 'non-JSON response';
    throw new Error(`Expected HTTP ${expected}${code ? `/${code}` : ''}, received ${response.status} (${detail})`);
  }
  return response.body;
}
