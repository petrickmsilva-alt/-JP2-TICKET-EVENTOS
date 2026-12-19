import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PaymentService } from './payment.service';

@Injectable()
export class ReconciliationWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReconciliationWorker.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly payments: PaymentService) {}

  onModuleInit(): void {
    const configured = Number(process.env.PAYMENT_RECONCILIATION_INTERVAL_MS ?? 60_000);
    if (!Number.isInteger(configured) || configured < 0 || (configured > 0 && configured < 15_000) || configured > 300_000) {
      throw new Error('PAYMENT_RECONCILIATION_INTERVAL_MS must be 0 or between 15000 and 300000');
    }
    if (configured === 0) return;
    this.timer = setInterval(() => {
      void this.payments.reconcileDue().catch((error: unknown) => {
        this.logger.error(JSON.stringify({
          event: 'payment.reconciliation_worker_failed',
          errorName: error instanceof Error ? error.name : 'UnknownError',
        }));
      });
    }, configured);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
