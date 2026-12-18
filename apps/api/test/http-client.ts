export interface TestResponse {
  status: number;
  body: any;
  headers: Headers;
}

export class HttpClient {
  private readonly cookies = new Map<string, string>();

  constructor(private readonly baseUrl: string) {}

  async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<TestResponse> {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const multipart = typeof FormData !== 'undefined' && body instanceof FormData;
    const init: RequestInit = {
      method,
      headers: {
        ...(body !== undefined && !multipart ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      redirect: 'manual',
    };
    if (body !== undefined) init.body = multipart ? body as FormData : JSON.stringify(body);
    const response = await fetch(`${this.baseUrl}${path}`, init);
    for (const value of response.headers.getSetCookie()) {
      const pair = value.split(';', 1)[0]!;
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator);
      const cookieValue = pair.slice(separator + 1);
      if (!cookieValue || /max-age=0/iu.test(value)) this.cookies.delete(name);
      else this.cookies.set(name, cookieValue);
    }
    const text = await response.text();
    let parsed: any = null;
    if (text) {
      try { parsed = JSON.parse(text); } catch { parsed = text; }
    }
    return { status: response.status, body: parsed, headers: response.headers };
  }

  async mutation(method: string, path: string, body: unknown = {}, idempotencyKey?: string): Promise<TestResponse> {
    const csrf = this.cookies.get('jp2_csrf');
    return this.request(method, path, body, {
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    });
  }

  async upload(
    path: string,
    fields: Record<string, string>,
    file: { name: string; type: string; contents: Uint8Array },
    idempotencyKey: string,
  ): Promise<TestResponse> {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    form.append('file', new Blob([file.contents], { type: file.type }), file.name);
    const csrf = this.cookies.get('jp2_csrf');
    return this.request('POST', path, form, {
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
      'idempotency-key': idempotencyKey,
    });
  }

  cookie(name: string): string | undefined {
    return this.cookies.get(name);
  }

  setCookie(name: string, value: string): void {
    this.cookies.set(name, value);
  }

  snapshot(): Map<string, string> {
    return new Map(this.cookies);
  }

  restore(snapshot: Map<string, string>): void {
    this.cookies.clear();
    for (const [name, value] of snapshot) this.cookies.set(name, value);
  }
}
