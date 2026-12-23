import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { FieldCrypto } from '@jp2/database';
import { z } from 'zod';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { payoutWebhookEventSchema } from '@jp2/contracts';
import { PayoutService } from './payout.service';

/**
 * Payout transfer webhook. Authenticated by HMAC verification against the
 * stored provider-config webhook secret (environment test/live) — the secret
 * is decrypted server-side and never returned. Idempotent via the
 * payout_webhook_events dedupe record; auditable as an immutable trail.
 */
@Injectable()
export class PayoutWebhookService {
  private readonly crypto: FieldCrypto;

  constructor(
    private readonly database: DatabaseService,
    private readonly payouts: PayoutService,
  ) {
    const key = process.env.AUTH_ENCRYPTION_KEY;
    if (!key) throw new Error('AUTH_ENCRYPTION_KEY is required');
    this.crypto = new FieldCrypto(key);
  }

  async handle(
    rawBody: Buffer | undefined,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<{ received: true; duplicate: boolean; payoutId?: string }> {
    if (!rawBody || rawBody.length === 0 || rawBody.length > 32_768) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'WEBHOOK_BODY_INVALID', 'Webhook body must be non-empty JSON up to 32 KiB');
    }
    const verification = await this.verify(rawBody, headers);
    return this.database.withSystem(async (tx) => {
      const parsed = payoutWebhookEventSchema.parse(verification.event);
      // Dedupe + idempotency: one record per provider event.
      const existing = await tx.payoutWebhookEvent.findFirst({
        where: { provider: verification.provider, providerEventId: parsed.providerEventId },
      });
      if (existing) {
        if (existing.providerPayoutId !== parsed.providerPayoutId || existing.event !== parsed.event) {
          throw new ApiException(HttpStatus.CONFLICT, 'WEBHOOK_EVENT_CONFLICT', 'Event ID was already seen with different content');
        }
        return { received: true as const, duplicate: true as const };
      }
      const applied = await this.payouts.applyTransferEvent(tx, {
        providerPayoutId: parsed.providerPayoutId,
        event: parsed.event,
      });
      try {
        await tx.payoutWebhookEvent.create({
          data: {
            provider: verification.provider,
            providerEventId: parsed.providerEventId,
            providerPayoutId: parsed.providerPayoutId,
            event: parsed.event,
            payloadHash: verification.payloadHash,
            status: 'PROCESSED',
          },
        });
      } catch {
        // Lost the race to a concurrent duplicate — treat as duplicate.
        return { received: true as const, duplicate: true as const };
      }
      return {
        received: true as const,
        duplicate: false as const,
        ...(applied ? { payoutId: applied.payoutId } : {}),
      };
    });
  }

  private async verify(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<{ provider: string; event: z.infer<typeof payoutWebhookEventSchema>; payloadHash: string }> {
    const header = (name: string): string => {
      const value = headers[name.toLowerCase()];
      if (typeof value !== 'string' || !value) {
        throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'Webhook headers are missing or ambiguous');
      }
      return value;
    };
    const signature = header('x-payout-signature');
    const tsHeader = header('x-payout-timestamp');
    const tsSeconds = Number(tsHeader);
    if (!/^\d+$/u.test(tsHeader) || !Number.isSafeInteger(tsSeconds)) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'Invalid timestamp');
    }
    const now = Date.now();
    const tsMs = tsSeconds < 10_000_000_000 ? tsSeconds * 1000 : tsSeconds;
    if (Math.abs(now - tsMs) > 300_000 || tsMs > now + 30_000) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_REPLAY_WINDOW', 'Webhook timestamp outside the replay window');
    }
    const payloadHash = createHash('sha256').update(rawBody).digest('hex');
    let payload: unknown;
    try { payload = JSON.parse(rawBody.toString('utf8')); } catch {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'WEBHOOK_BODY_INVALID', 'Webhook body is not valid JSON');
    }
    const parsed = payoutWebhookEventSchema.safeParse(payload);
    if (!parsed.success) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'WEBHOOK_BODY_INVALID', 'Unsupported payout webhook event');
    }
    const event = parsed.data;
    const manifest = `${event.providerPayoutId}:${event.providerEventId}:${event.event}:${event.occurredAt}:${tsHeader}`;

    // Try every stored config (test/live); the one whose secret verifies wins.
    const configs = await this.database.withSystem(async (tx) => tx.pSPProviderConfig.findMany({ where: { webhookSecretEncrypted: { not: null } } }));
    let matched: { provider: string; secret: string } | null = null;
    for (const config of configs) {
      const secret = config.webhookSecretEncrypted ? this.crypto.decrypt(config.webhookSecretEncrypted) : null;
      if (!secret) continue;
      const expected = createHmac('sha256', secret).update(manifest, 'utf8').digest('hex');
      // timingSafeEqual compares equal-length buffers
      const candidate = Buffer.from(signature, 'hex');
      const ref = Buffer.from(expected, 'hex');
      if (candidate.length === ref.length && timingSafeEqual(candidate, ref)) {
        if (matched) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'WEBHOOK_AMBIGUOUS', 'Multiple provider configs match — configure only one webhook secret');
        matched = { provider: config.providerCode, secret };
      }
    }
    if (!matched) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'Webhook signature verification failed');
    }
    return { provider: matched.provider, event, payloadHash };
  }
}
