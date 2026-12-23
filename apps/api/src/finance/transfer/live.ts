import { HttpStatus } from '@nestjs/common';
import { ApiException } from '../../common/api-exception';
import type { TransferProvider, TransferProviderInput, TransferStatus } from './provider';

export interface LiveTransferProviderOptions {
  enabled: boolean;
}

/**
 * LIVE transfer provider seam.
 *
 * The PSP contract is NOT invented here. This provider is the explicit seam
 * for the official provider implementation: it is fail-fast until the Diretor
 * verifies the official documentation and enables the environment in the
 * finance console. Until then it must never move money. Do not add endpoint
 * paths, fields or capabilities without verification against the official
 * documentation of the selected provider.
 */
export class LiveTransferProvider implements TransferProvider {
  readonly providerCode: string;
  readonly environment = 'live' as const;

  constructor(
    private readonly code: string,
    private readonly options: LiveTransferProviderOptions,
  ) {
    this.providerCode = code;
  }

  async createTransfer(_input: TransferProviderInput): Promise<{ status: 'accepted' | 'rejected'; providerPayoutId?: string; reason?: string }> {
    throw this.unavailable();
  }

  async getTransferStatus(_providerPayoutId: string): Promise<TransferStatus> {
    throw this.unavailable();
  }

  private unavailable(): ApiException {
    if (!this.options.enabled) {
      return new ApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'PAYOUT_PROVIDER_NOT_ENABLED',
        `Provider "${this.providerCode}" is not enabled for live transfers. Use the finance console to configure and enable the provider.`,
      );
    }
    return new ApiException(
      HttpStatus.SERVICE_UNAVAILABLE,
      'PAYOUT_PROVIDER_UNVERIFIED',
      `Provider "${this.providerCode}" is enabled but its live implementation is not verified in this contour. Verified integration is pending the official contract check.`,
    );
  }
}
