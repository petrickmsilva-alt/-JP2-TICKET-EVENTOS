'use client';

/**
 * Environment indicator — always visible, never mixed into commercial names.
 * HOMOLOGAÇÃO (amber) when the public flag is on; TESTE (gray) otherwise.
 * There is intentionally no LIVE mode in this build (ENABLE_REAL_APPROVALS=false).
 */
export function EnvironmentChip() {
  const homologation = process.env.NEXT_PUBLIC_HOMOLOGACAO_MODE === 'true';
  return (
    <span
      className={`mp-env-chip${homologation ? ' mp-env-chip--homologacao' : ' mp-env-chip--test'}`}
      data-testid="environment-chip"
      title={homologation ? 'Ambiente de homologação — sem efeitos reais' : 'Ambiente de teste — sem efeitos reais'}
    >
      <span className="mp-env-chip-dot" aria-hidden="true" />
      {homologation ? 'HOMOLOGAÇÃO' : 'TESTE'}
    </span>
  );
}
