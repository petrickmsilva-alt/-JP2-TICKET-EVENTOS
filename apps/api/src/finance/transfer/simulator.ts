import { randomUUID } from 'node:crypto';
import type { TransferProvider, TransferProviderInput, TransferStatus } from './provider';

type TransferOutcome = 'paid' | 'failed' | 'requires_action' | 'processing';

/**
 * Deterministic in-process PSP simulator for the TEST environment.
 *
 * Behavior is fully driven by the environment, so tests can see every branch:
 * - PAYOUT_SIM_OUTCOME: 'paid' | 'failed' | 'requires_action' | 'processing' (default 'paid')
 * - PAYOUT_SIM_QUERIES_BEFORE_FINAL (default 1): queries before the final outcome, then the final outcome.
 *   - 'processing' always returns 'processing' (keeps the payout visible in the processing queue).
 * - PAYOUT_SIM_CREATE_OUTCOME: 'rejected' → the transfer is refused synchronously.
 *
 * This simulator never touches the network and never moves money. The IDs it
 * returns are marked as simulated and must never be interpreted as real transfer
 * references.
 */
export class SimulatorTransferProvider implements TransferProvider {
  readonly providerCode = 'test-simulator';
  readonly environment = 'test' as const;
  private readonly counters = new Map<string, number>();

  async createTransfer(input: TransferProviderInput): Promise<{ status: 'accepted' | 'rejected'; providerPayoutId?: string; reason?: string }> {
    const outcome = (process.env.PAYOUT_SIM_CREATE_OUTCOME ?? 'accepted').trim().toLowerCase();
    if (outcome === 'rejected') {
      return { status: 'rejected', reason: 'Payment provider rejected the transfer' };
    }
    void input;
    const providerPayoutId = `payout_sim_${randomUUID()}`;
    this.counters.set(providerPayoutId, 0);
    return { status: 'accepted', providerPayoutId };
  }

  async getTransferStatus(providerPayoutId: string): Promise<TransferStatus> {
    const outcome = (process.env.PAYOUT_SIM_OUTCOME ?? 'paid').trim().toLowerCase() as TransferOutcome;
    void this.counters;
    if (outcome === 'processing') {
      return { status: 'processing' };
    }
    const queries = (this.counters.get(providerPayoutId) ?? 0) + 1;
    this.counters.set(providerPayoutId, queries);
    const final = ((): TransferStatus => {
      if (outcome === 'failed') return { status: 'failed', failureReason: 'Payment provider rejected the transfer' };
      if (outcome === 'requires_action') return { status: 'requires_action', failureReason: 'Payment provider requires an action' };
      return { status: 'paid' }; // default
    })();
    const minQueries = Number(process.env.PAYOUT_SIM_QUERIES_BEFORE_FINAL ?? '1');
    if (!Number.isFinite(minQueries) || minQueries < 1 || queries > minQueries) return final;
    return { status: 'processing' };
  }
}
