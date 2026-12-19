import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { mercadoPagoSettings } from './mercado-pago.config';
import { verifyMercadoPagoWebhook } from './mercado-pago-webhook';
import { PaymentService } from './payment.service';

@Injectable()
export class WebhookService {
  constructor(
    private readonly database: DatabaseService,
    private readonly payments: PaymentService,
  ) {}

  async handleMercadoPago(
    rawBody: Buffer | undefined,
    headers: Record<string, string | string[] | undefined>,
    originalUrl: string,
    correlationId: string,
  ): Promise<Record<string, unknown>> {
    if (!rawBody) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'WEBHOOK_RAW_BODY_REQUIRED', 'The raw JSON body is required for signature verification');
    }
    const verified = verifyMercadoPagoWebhook(rawBody, headers, originalUrl, mercadoPagoSettings({ webhook: true }));
    const resourceId = verified.notification.data.id;
    const claim = await this.database.withSystem(async (tx) => {
      const lockKeys = [
        `mercadopago:notification:${verified.notificationId}`,
        `mercadopago:request:${verified.requestId}`,
      ].sort();
      for (const key of lockKeys) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key})::bigint)`;
      }
      const existing = await tx.paymentWebhookEvent.findMany({ where: {
        provider: 'MERCADO_PAGO',
        OR: [
          { providerNotificationId: verified.notificationId },
          { providerRequestId: verified.requestId },
        ],
      }, take: 2 });
      if (existing.length > 1) this.conflict();
      const current = existing[0];
      if (current) {
        if (current.providerNotificationId !== verified.notificationId
          || current.providerRequestId !== verified.requestId
          || current.payloadHash !== verified.payloadHash || current.resourceId !== resourceId) {
          this.conflict();
        }
        if (current.status === 'PROCESSED' || current.status === 'IGNORED') {
          return { duplicate: true as const, id: current.id, status: current.status };
        }
        const claimed = await tx.paymentWebhookEvent.updateMany({ where: {
          id: current.id,
          OR: [
            { status: 'RECEIVED' }, { status: 'FAILED' },
            { status: 'PROCESSING', updatedAt: { lt: new Date(Date.now() - 5 * 60_000) } },
          ],
        }, data: {
          status: 'PROCESSING', attemptCount: { increment: 1 }, lastErrorCode: null,
        } });
        if (claimed.count !== 1) {
          throw new ApiException(HttpStatus.CONFLICT, 'WEBHOOK_PROCESSING', 'The same notification is already being processed');
        }
        return { duplicate: false as const, id: current.id, status: current.status };
      }
      const created = await tx.paymentWebhookEvent.create({ data: {
        provider: 'MERCADO_PAGO', providerNotificationId: verified.notificationId,
        providerRequestId: verified.requestId, resourceType: 'order', resourceId,
        payloadHash: verified.payloadHash, status: 'PROCESSING',
      } });
      return { duplicate: false as const, id: created.id, status: created.status };
    });
    if (claim.duplicate) return { received: true, duplicate: true, status: claim.status };

    try {
      const result = await this.payments.reconcileResource(resourceId, { source: 'WEBHOOK', correlationId });
      const status = result.ignored ? 'IGNORED' : 'PROCESSED';
      await this.database.withSystem((tx) => tx.paymentWebhookEvent.updateMany({
        where: { id: claim.id, status: 'PROCESSING' },
        data: { status, processedAt: new Date(), lastErrorCode: null },
      }));
      return { received: true, duplicate: false, status, orderStatus: result.orderStatus, paymentStatus: result.paymentStatus };
    } catch (error) {
      const code = error instanceof ApiException ? error.code
        : error instanceof Error ? error.name.slice(0, 120) : 'UNKNOWN_ERROR';
      await this.database.withSystem((tx) => tx.paymentWebhookEvent.updateMany({
        where: { id: claim.id, status: 'PROCESSING' },
        data: { status: 'FAILED', lastErrorCode: code.slice(0, 120) },
      }));
      throw error;
    }
  }

  private conflict(): never {
    throw new ApiException(HttpStatus.CONFLICT, 'WEBHOOK_REPLAY_CONFLICT', 'Notification ID or request ID was already used with different content');
  }
}
