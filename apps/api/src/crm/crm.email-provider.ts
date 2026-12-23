import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Contrato do provedor de e-mail do CRM.
 *
 * A plataforma nunca envia e-mails de verdade sem configuração e autorização
 * explícitas: o único provedor disponível hoje é o "unconfigured", que não
 * inventa credenciais nem capacidades. Quando um provedor real for adotado,
 * ele deve implementar este contrato sem quebrar nenhuma regra de CRM.
 */
export interface EmailSenderPort {
  /** Código do provedor (ex.: 'unconfigured'). Nunca retornar dados de credencial. */
  readonly code: string;
  /** Se o provedor está totalmente configurado e autorizado a enviar. */
  readonly ready: boolean;
  send(input: {
    to: string;
    subject: string;
    bodyHtml: string;
    headAndBody: boolean;
  }): Promise<EmailSenderResult>;
}

export interface EmailSenderResult {
  provider: string;
  providerMessageId: string | null;
  status: 'sent' | 'failed';
  errorCode?: string;
}

/** Códigos de erro retornados pelo provedor (ou internos) — sem credenciais. */
export const EMAIL_TRANSIENT_ERROR_CODES = ['RATE_LIMITED', 'PROVIDER_UNAVAILABLE', 'PROVIDER_TIMEOUT'] as const;

/** Erros transientes que justificam repetição controlada (backoff). */
export function isTransientEmailError(errorCode: string | undefined): boolean {
  if (!errorCode) return false;
  return (EMAIL_TRANSIENT_ERROR_CODES as readonly string[]).includes(errorCode);
}

/** Delays de retry controlados (máx. 1 tentativa por intervalo até o teto). */
export function retryDelayMs(attempt: number): number {
  const base = 500;
  const max = 8_000;
  return Math.min(base * Math.pow(2, attempt - 1), max);
}

/** Limites de tentativas por destinatário — nunca repetição em cadeia infinita. */
export const EMAIL_SEND_MAX_ATTEMPTS = 3;

/** Provedor que nunca envia: falha explicitamente sem inventar entrega. */
export class UnconfiguredEmailProvider implements EmailSenderPort {
  readonly code = 'unconfigured';
  readonly ready = false;
  async send(): Promise<EmailSenderResult> {
    return { provider: this.code, providerMessageId: null, status: 'failed', errorCode: 'PROVIDER_NOT_CONFIGURED' };
  }
}

export const emailProviderFactory: (providerCode?: string) => EmailSenderPort = (providerCode) => {
  if (!providerCode || providerCode === 'unconfigured') return new UnconfiguredEmailProvider();
  // Any other provider is not implemented yet: honest refusal, never a fake adapter.
  return new UnconfiguredEmailProvider();
};

/* ---------------- Configuração de provedor (admin) ---------------- */

export interface EmailProviderConfiguration {
  EMAIL_PROVIDER_CODE?: string;
  EMAIL_API_KEY?: string;
  EMAIL_API_SECRET?: string;
  EMAIL_WEBHOOK_SECRET?: string;
  EMAIL_FROM_EMAIL?: string;
  EMAIL_API_BASE_URL?: string;
}

export interface EmailProviderPresentation {
  providerCode: string;
  /** Configured = some credentials are present in the runtime environment. */
  configured: boolean;
  /** Ready = configured AND supported AND authorized to send. */
  ready: boolean;
  /** Protected credentials presence flags — never the secret value itself. */
  credentialsPresent: { apiKey: boolean; webhookSecret: boolean; apiBaseUrl: boolean; fromEmail: boolean };
  /** Supported = the adapter exists and is wired to the configured code. */
  supported: boolean;
  note: string;
}

/**
 * Read-only presentation of the email provider configuration. The only
 * supported code is 'unconfigured'; any other code is reported honestly as
 * configured-but-unsupported. Secrets are never returned — only presence.
 */
export function emailProviderStatus(env: EmailProviderConfiguration = process.env as EmailProviderConfiguration): EmailProviderPresentation {
  const code = env.EMAIL_PROVIDER_CODE?.trim() || 'unconfigured';
  const configured = Boolean(
    env.EMAIL_API_KEY?.trim() || env.EMAIL_API_SECRET?.trim() || env.EMAIL_WEBHOOK_SECRET?.trim(),
  );
  const credentialsPresent = {
    apiKey: Boolean(env.EMAIL_API_KEY?.trim()),
    webhookSecret: Boolean(env.EMAIL_WEBHOOK_SECRET?.trim()),
    apiBaseUrl: Boolean(env.EMAIL_API_BASE_URL?.trim()),
    fromEmail: Boolean(env.EMAIL_FROM_EMAIL?.trim()),
  };
  const supported = code === 'unconfigured' || code === '';
  return {
    providerCode: code,
    configured,
    ready: false,
    credentialsPresent,
    supported,
    note: supported
      ? 'No email provider is configured; the CRM never sends real email without explicit configuration and authorization.'
      : 'This provider code is not implemented by this deployment; sends remain refused honestly.',
  };
}

export interface EmailConnectivityResult {
  providerCode: string;
  ready: boolean;
  checkedAt: string;
  errorCode: string;
  note: string;
}

/**
 * Connectivity check. Honest always: unconfigured providers fail with
 * PROVIDER_NOT_CONFIGURED; unsupported codes fail with PROVIDER_NOT_SUPPORTED;
 * there is no fake "ok".
 */
export function checkEmailProviderConnectivity(env: EmailProviderConfiguration = process.env as EmailProviderConfiguration): EmailConnectivityResult {
  const status = emailProviderStatus(env);
  const checkedAt = new Date().toISOString();
  if (!status.supported) {
    return {
      providerCode: status.providerCode, ready: false, checkedAt,
      errorCode: 'PROVIDER_NOT_SUPPORTED',
      note: 'The configured provider code is not implemented by this deployment; no live check is attempted.',
    };
  }
  if (!status.configured) {
    return {
      providerCode: status.providerCode, ready: false, checkedAt,
      errorCode: 'PROVIDER_NOT_CONFIGURED',
      note: 'No email provider credentials are configured. The CRM never sends real email without explicit configuration and authorization.',
    };
  }
  // Configured with a supported code is impossible today (unconfigured is the
  // only supported code and config injection is unsupported); be honest.
  return {
    providerCode: status.providerCode, ready: false, checkedAt,
    errorCode: 'PROVIDER_NOT_SUPPORTED',
    note: 'Provider credentials are present but no adapter is implemented for this code.',
  };
}

/* ---------------- Webhook verification ---------------- */

const WEBHOOK_MAX_BODY_BYTES = 32_768;

export interface VerifiedEmailWebhook {
  event: 'delivered' | 'opened' | 'clicked' | 'failed' | 'hard_bounce' | 'rejected';
  providerMessageId: string | null;
  email: string | null;
  campaignId: string | null;
  userId: string | null;
  reason: string | null;
  payloadHash: string;
}

/**
 * Verify the HMAC signature of a provider webhook. Returns the parsed event
 * or null when the signature is absent/invalid (the caller maps that to a
 * 401). Never throws for a well-formed caller; callers map failure honestly.
 */
export function verifyEmailWebhookSignature(
  rawBody: Buffer | undefined,
  headers: Record<string, string | string[] | undefined>,
  secret: string | undefined,
): boolean {
  if (!rawBody || rawBody.length === 0 || rawBody.length > WEBHOOK_MAX_BODY_BYTES) return false;
  if (!secret) return false;
  const header = headers['x-jp2-email-signature'];
  const signature = Array.isArray(header) ? header[0] : header;
  if (!signature || !signature.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const received = signature.slice('sha256='.length);
  if (received.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

/**
 * Minimal zod-free parser — the raw event shape is validated at the service
 * layer where the rules (userId vs email, campaignId/userId consistency)
 * live. This helper only guards size and JSON shape.
 */
export function parseEmailWebhookPayload(rawBody: Buffer | undefined): unknown {
  if (!rawBody || rawBody.length === 0 || rawBody.length > WEBHOOK_MAX_BODY_BYTES) return null;
  try {
    return JSON.parse(rawBody.toString('utf8'));
  } catch {
    return null;
  }
}
