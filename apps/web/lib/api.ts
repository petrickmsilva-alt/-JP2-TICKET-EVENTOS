export interface ApiProblem {
  status: number;
  code: string;
  detail: string;
  correlationId?: string;
  issues?: Array<{ path: string; message: string }>;
}

export class ApiError extends Error {
  constructor(public readonly problem: ApiProblem) {
    super(problem.detail);
    this.name = 'ApiError';
  }
}

export function csrfFromCookie(cookieHeader: string): string | undefined {
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== 'jp2_csrf') continue;
    const value = part.slice(separator + 1).trim();
    try { return decodeURIComponent(value) || undefined; } catch { return value || undefined; }
  }
  return undefined;
}

export interface ApiRequestInit {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
}

/** Browser-only same-origin client. The Next server proxies /api/v1 to the API. */
export async function apiFetch<T>(path: string, init: ApiRequestInit = {}): Promise<T> {
  if (!path.startsWith('/') || path.startsWith('//')) throw new Error('API path must be relative');
  const method = init.method ?? 'GET';
  const csrf = typeof document === 'undefined' ? undefined : csrfFromCookie(document.cookie);
  const headers: Record<string, string> = { accept: 'application/json', ...init.headers };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrf) headers['x-csrf-token'] = csrf;
  const response = await fetch(`/api/v1${path}`, {
    method,
    credentials: 'same-origin',
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  if (response.status === 204) return undefined as T;
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    throw new ApiError({
      status: response.status,
      code: typeof payload?.code === 'string' ? payload.code : `HTTP_${response.status}`,
      detail: typeof payload?.detail === 'string' ? payload.detail : 'Request failed',
      ...(typeof payload?.correlationId === 'string' ? { correlationId: payload.correlationId } : {}),
      ...(Array.isArray(payload?.issues) ? { issues: payload.issues as NonNullable<ApiProblem['issues']> } : {}),
    });
  }
  // A 2xx response with an unparseable body or an explicit JSON `null` payload is
  // NOT a valid empty result — treat it as a source error instead of silently
  // returning `null` as a ready/empty value.
  if (payload === null || typeof payload !== 'object') {
    throw new ApiError({
      status: response.status,
      code: 'INVALID_RESPONSE',
      detail: 'Resposta inválida do servidor (corpo não é um objeto JSON).',
    });
  }
  return payload as T;
}
