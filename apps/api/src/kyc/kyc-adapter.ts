import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiException } from '../common/api-exception';

/**
 * Fluxo H — adaptadores KYC.
 *
 * Adapters são plugáveis por provedor e ambiente. Nenhum requisito jurídico
 * é inventado aqui: as regras de exigência (documentos, dados) são
 * decididas pelo PSP/contrato e configuradas externamente.
 *
 *  - simulated-kyc (test): adapter de simulação determinístico. Inicia a
 *    validação de forma assíncrona (retorna PENDING) e nunca declara
 *    resultado — a conclusão chega pelo webhook autenticado (ou pela
 *    simulação explícita no ambiente TEST).
 *  - live-stub (live): nunca conecta a um provedor real até uma integração
 *    formal ser autorizada; qualquer tentativa falha com 503.
 */
export interface KycProviderAdapter {
  readonly providerCode: string;
  readonly environment: 'test' | 'live';
  start(input: { organizerId: string }): Promise<{ referenceId: string; status: 'PENDING' }>;
}

@Injectable()
export class KycAdapterRegistry {
  adapters(): KycProviderAdapter[] {
    return [
      {
        providerCode: 'simulated-kyc',
        environment: 'test',
        async start(input: { organizerId: string }) {
          // Deterministic reference; validation completes via webhook/manual review.
          return { referenceId: `kyc_sim_${input.organizerId.slice(0, 8)}_${randomUUID().slice(0, 8)}`, status: 'PENDING' as const };
        },
      },
      {
        providerCode: 'any-live-provider',
        environment: 'live',
        async start() {
          throw new ApiException(
            HttpStatus.SERVICE_UNAVAILABLE,
            'KYC_LIVE_NOT_REGISTERED',
            'Nenhum provedor KYC LIVE está registrado neste ambiente. A integração real precisa ser autorizada e configurada antes de qualquer ativação.',
          );
        },
      },
    ];
  }

  resolve(providerCode: string, environment: 'test' | 'live'): KycProviderAdapter {
    const adapter = this.adapters().find((item) => item.providerCode === providerCode
      || (item.providerCode === 'any-live-provider' && environment === 'live'));
    if (!adapter) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'KYC_ADAPTER_NOT_FOUND',
        `Nenhum adaptador KYC registrado para ${providerCode} (${environment})`,
      );
    }
    if (adapter.environment !== environment) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'KYC_ADAPTER_ENV_MISMATCH',
        `O adaptador ${providerCode} não suporta o ambiente ${environment}`,
      );
    }
    return adapter;
  }
}
