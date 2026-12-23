/**
 * Transfer provider seam (Fluxo G). The provider interface is provider-neutral:
 * it returns the outcomes the state machine needs — sync acceptance, async
 * status, failure and requires-action — and never invents PSP contracts.
 *
 * Only the simulator provider is implemented and exercised in this contour.
 * The live provider is deliberately not enabled: it is fail-fast until the
 * official PSP contract is verified and the platform admin enables it.
 */
export interface TransferProviderInput {
  payoutId: string;
  organizerId: string;
  amountCents: number;
  currencyCode: string;
  providerReference: string;
  destinationRef: string;
}

export interface TransferCreateResult {
  /** 'accepted' = PSP took the transfer; 'rejected' = PSP refused the transfer. */
  status: 'accepted' | 'rejected';
  providerPayoutId?: string;
  reason?: string;
}

export type TransferStatusValue = 'pending' | 'processing' | 'paid' | 'failed' | 'requires_action';

export interface TransferStatus {
  status: TransferStatusValue;
  failureReason?: string;
}

export interface TransferProvider {
  readonly providerCode: string;
  readonly environment: 'test' | 'live';
  createTransfer(input: TransferProviderInput): Promise<TransferCreateResult>;
  getTransferStatus(providerPayoutId: string): Promise<TransferStatus>;
}

export interface TransferProviderDescriptor {
  id: string;
  environment: 'test' | 'live';
  enabled: boolean;
  lastVerifiedAt: string | null;
}
