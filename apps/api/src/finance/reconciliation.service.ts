import { Injectable } from '@nestjs/common';
import type { ReconciliationReport, ReconciliationQuery } from '@jp2/contracts';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { AuthorizationService } from '../identity/authorization.service';
import type { RequestContext } from '../common/request-context';
import { resolveTransferProviderForPayout } from './transfer/resolve';

@Injectable()
export class ReconciliationService {
  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
  ) {}

  /**
   * Reconcile internal payout state against the provider's transfer state and
   * flag the divergent rows. Never mutates payouts — it only reports. A row is
   * divergent when the provider reports a different state (or the external
   * reference is absent/duplicated); the CONCILIATION is a manual review.
   */
  async report(context: RequestContext, query: ReconciliationQuery): Promise<ReconciliationReport> {
    const { principal } = context;
    this.authorization.assert(principal, 'finance.payouts.manage');
    return this.database.withPrincipal(principal, async (tx) => {
      const rows = await tx.payout.findMany({
        where: {
          status: { in: ['APPROVED', 'PROCESSING', 'REQUIRES_ACTION', 'PAID'] },
          ...(query.organizerId ? { organizerId: query.organizerId } : {}),
        },
        select: { id: true, organizerId: true, status: true, amount: true, providerPayoutId: true },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      const { provider } = await resolveTransferProviderForPayout(tx);
      const items: ReconciliationReport['items'] = [];
      const providerIds = new Map<string, string[]>();
      for (const row of rows) {
        if (row.providerPayoutId) {
          const list = providerIds.get(row.providerPayoutId) ?? [];
          list.push(row.id);
          providerIds.set(row.providerPayoutId, list);
        }
      }
      for (const row of rows) {
        const duplicates = row.providerPayoutId ? providerIds.get(row.providerPayoutId)?.length : 0;
        let providerStatus: string | null = null;
        let detail = '';
        let divergent = false;
        if (!row.providerPayoutId) {
          divergent = true;
          detail = 'Missing provider transfer reference (after approval)';
        } else if (duplicates && duplicates > 1) {
          divergent = true;
          detail = 'Provider transfer reference is shared by multiple payouts';
        } else {
          try {
            providerStatus = (await provider.getTransferStatus(row.providerPayoutId)).status;
            if (row.status === 'PAID' && providerStatus !== 'paid') {
              divergent = true;
              detail = `Internal status PAID but provider reports "${providerStatus}"`;
            } else if (row.status === 'APPROVED' && providerStatus === 'failed') {
              divergent = true;
              detail = 'Provider reports the transfer as failed';
            } else if (row.status === 'PROCESSING' && providerStatus === 'paid') {
              divergent = true;
              detail = 'Provider reports paid — internal state should advance to PAID';
            } else if (row.status === 'PROCESSING' && providerStatus === 'failed') {
              divergent = true;
              detail = 'Provider reports failed — reservation should be released';
            } else if (row.status === 'REQUIRES_ACTION' && ['paid', 'failed'].includes(providerStatus)) {
              divergent = true;
              detail = `Provider reports "${providerStatus}" — internal state should advance`;
            } else if (row.status === 'REQUIRES_ACTION' && providerStatus === 'requires_action') {
              detail = '';
            } else {
              detail = '';
            }
          } catch (error) {
            detail = error instanceof ApiException && error.getStatus() === 503
              ? 'Provider unavailable — verification deferred'
              : 'Provider status query failed';
          }
        }
        items.push({
          payoutId: row.id,
          organizerId: row.organizerId,
          status: row.status,
          amountCents: Number(row.amount),
          providerPayoutId: row.providerPayoutId,
          providerStatus,
          divergent,
          detail: detail || null,
        });
      }
      const byStatus: Record<string, number> = {};
      for (const item of items) byStatus[item.status] = (byStatus[item.status] ?? 0) + 1;
      return {
        generatedAt: new Date().toISOString(),
        summary: {
          total: items.length,
          byStatus,
          diverged: items.filter((item) => item.divergent).length,
        },
        items,
      };
    });
  }
}
