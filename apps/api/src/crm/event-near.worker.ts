import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { CrmService } from './crm.service';

/**
 * Periodic sweep for the event_near automation trigger. Every interval (default 5
 * minutes, 0 disables) the worker asks the CRM service for published events
 * that enter an enabled event_near rule's window and enqueues automation runs.
 * The runs are idempotent, so repeated sweeps never enqueue duplicate work.
 */
@Injectable()
export class EventNearSweepWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EventNearSweepWorker.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly crm: CrmService) {}

  onModuleInit(): void {
    const configured = Number(process.env.CRM_EVENT_NEAR_INTERVAL_MS ?? 300_000);
    if (!Number.isInteger(configured) || configured < 0 || (configured > 0 && configured < 15_000) || configured > 900_000) {
      throw new Error('CRM_EVENT_NEAR_INTERVAL_MS must be 0 or between 15000 and 900000');
    }
    if (configured === 0) return;
    this.timer = setInterval(() => {
      void this.crm.sweepEventNear().catch((error: unknown) => {
        this.logger.error(JSON.stringify({
          event: 'crm.event_near_sweep_failed',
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
