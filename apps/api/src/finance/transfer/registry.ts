import type { TransferProvider } from './provider';
import { SimulatorTransferProvider } from './simulator';
import { LiveTransferProvider } from './live';

export interface ResolveTransferProviderInput {
  environment: 'test' | 'live';
  providerCode: string;
  enabled: boolean;
}

const instances = new Map<string, TransferProvider>();

/**
 * Resolve the transfer provider for the environment.
 *
 * - TEST always resolves to the in-memory simulator (memoized per contour so a
 *   provider instance keeps its transfer counter across calls).
 * - LIVE resolves to the fail-fast live provider. It is never enabled here —
 *   the Diretor configures and enables the live provider through the finance
 *   console. No LIVE transfer happens automatically in this contour.
 */
export function resolveTransferProvider(input: ResolveTransferProviderInput): TransferProvider {
  if (input.environment === 'test') {
    const key = `test:${input.providerCode}`;
    let instance = instances.get(key);
    if (!instance) {
      instance = new SimulatorTransferProvider();
      instances.set(key, instance);
    }
    return instance;
  }
  if (input.environment === 'live') {
    const key = `live:${input.providerCode}`;
    let instance = instances.get(key);
    if (!instance) {
      instance = new LiveTransferProvider(input.providerCode, { enabled: input.enabled });
      instances.set(key, instance);
    }
    return instance;
  }
  throw new Error(`Unknown transfer provider environment "${input.environment}"`);
}

/** Test-only reset. */
export function resetTransferProviderInstances(): void {
  instances.clear();
}
