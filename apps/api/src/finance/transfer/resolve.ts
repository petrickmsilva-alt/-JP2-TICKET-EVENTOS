import type { Prisma } from '@jp2/database';
import type { TransferProvider } from './provider';
import { resolveTransferProvider } from './registry';

/**
 * Resolve the transfer provider for the current contour.
 *
 * - Environment 'test' (default, no live configuration): always the simulator.
 * - Environment 'live': the live provider, fail-fast unless enabled.
 * - A stored provider config row is used when present (admin-configured and
 *   enabled). In test mode, the simulator stays active when no live config
 *   exists. Anything else never enables LIVE automatically.
 */
export async function resolveTransferProviderForPayout(
  tx: Prisma.TransactionClient,
): Promise<{ provider: TransferProvider; environment: 'test' | 'live' }> {
  const requestedLive = (process.env.PAYOUT_ENVIRONMENT ?? 'test').trim().toLowerCase() === 'live';
  const code = (process.env.PAYOUT_PROVIDER_CODE ?? 'test-simulator').trim();

  let row: { environment: string; enabled: boolean; providerCode: string | null } | null = null;
  try {
    row = await tx.pSPProviderConfig.findFirst({
      where: requestedLive ? { environment: 'live', enabled: true } : { environment: 'test' },
      orderBy: { updatedAt: 'desc' },
      select: { environment: true, enabled: true, providerCode: true },
    });
  } catch {
    row = null;
  }

  if (row) {
    return {
      provider: resolveTransferProvider({
        environment: row.environment === 'live' ? 'live' : 'test',
        providerCode: row.providerCode ?? code,
        enabled: row.enabled,
      }),
      environment: row.environment === 'live' ? 'live' : 'test',
    };
  }

  if (requestedLive) {
    return {
      provider: resolveTransferProvider({ environment: 'live', providerCode: code, enabled: false }),
      environment: 'live',
    };
  }

  return {
    provider: resolveTransferProvider({ environment: 'test', providerCode: code, enabled: true }),
    environment: 'test',
  };
}
