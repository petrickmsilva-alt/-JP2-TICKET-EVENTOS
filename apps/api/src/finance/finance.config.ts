import { HttpStatus } from '@nestjs/common';
import { ApiException } from '../common/api-exception';

export interface FinanceFees {
  /** Platform commission rate in basis points (0 = no fee computed). */
  platformFeeBps: number;
  /** PSP fee rate in basis points (0 = no fee computed). */
  pspFeeBps: number;
}

function parseBps(value: string | undefined, name: string): number {
  if (value === undefined || value.trim() === '') return 0;
  if (!/^[0-9]{1,5}$/u.test(value.trim())) {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'FINANCE_NOT_CONFIGURED', `${name} must be an integer between 0 and 10000`);
  }
  const parsed = Number(value.trim());
  if (parsed < 0 || parsed > 10_000) {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'FINANCE_NOT_CONFIGURED', `${name} must be between 0 and 10000 (basis points)`);
  }
  return parsed;
}

/**
 * Fee policy is explicit configuration, never a hardcoded or inferred number.
 * Zero (the default) means the ledger records gross and net with no fees applied.
 */
export function financeFees(): FinanceFees {
  return {
    platformFeeBps: parseBps(process.env.FINANCE_PLATFORM_FEE_BPS, 'FINANCE_PLATFORM_FEE_BPS'),
    pspFeeBps: parseBps(process.env.FINANCE_PSP_FEE_BPS, 'FINANCE_PSP_FEE_BPS'),
  };
}

/** Per-event per-buyer quantity cap used at checkout reservation time. */
export function buyerEventMaxQuantity(): number {
  const value = process.env.BUYER_EVENT_MAX_QUANTITY;
  if (value === undefined || value.trim() === '') return 10;
  const parsed = Number(value.trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'FINANCE_NOT_CONFIGURED', 'BUYER_EVENT_MAX_QUANTITY must be an integer between 1 and 100');
  }
  return parsed;
}
