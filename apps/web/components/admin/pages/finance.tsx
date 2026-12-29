'use client';

import { useAdminData } from '../admin-context';
import { PageHeader } from '../page-header';
import { PagePermission, PageLoading } from '../page-states';
import { FinancePanel } from '../../finance-panel';
import { AdminFinancePanel } from '../../admin-finance-panel';
import { LiveActivationPanel } from '../../live-activation-panel';

/**
 * Finance page — KYC/Repasses/Reconciliação are presented as distinct blocks.
 * Nothing here is governed by the Eventos page's approval flow: technical event
 * approval never implies payout enablement, and payouts are never implied by it.
 */
export function FinancePage() {
  const { session, organizers, events, dataLoading } = useAdminData();

  const hasFinanceRead = session.permissions.includes('finance.settlements.read') || session.permissions.includes('finance.read.internal');
  const canManage = session.permissions.some((p) => p === 'finance.provider.manage' || p === 'finance.accounts.manage' || p === 'finance.payouts.manage');

  if (!hasFinanceRead && !canManage) {
    return (
      <>
        <PageHeader eyebrow="Operação" title="Financeiro" description="Repasses, PSP, contas e conciliação." />
        <PagePermission
          title="Financeiro"
          reason="Você não tem permissão de leitura financeira — as telas de repasse, PSP e conciliação ficam bloqueadas."
        />
      </>
    );
  }

  if (dataLoading && organizers.length === 0) {
    return (
      <>
        <PageHeader eyebrow="Operação" title="Financeiro" description="Repasses, PSP, contas e conciliação." />
        <PageLoading />
      </>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="Operação"
        title="Financeiro"
        description="Repasses, contas PSP, filas de repasse e conciliação — KYC e ativação LIVE ficam em blocos próprios, separados da aprovação operacional de eventos."
      />

      <section className="mp-admin-section" aria-labelledby="payouts-title">
        <p className="mp-eyebrow">Repasses</p>
        <h2 id="payouts-title">Pagamentos a organizadores</h2>
        <p className="muted mp-admin-section-desc">Repasses e situação de cada organizador — leitura e solicitação respeitam permissões efetivas.</p>
        {hasFinanceRead && <FinancePanel session={session} organizers={organizers} events={events} />}
      </section>

      <section className="mp-admin-section" aria-labelledby="psp-title">
        <p className="mp-eyebrow">PSP</p>
        <h2 id="psp-title">Provedores, contas e conciliação</h2>
        <p className="muted mp-admin-section-desc">Configuração de provedores PSP, contas de recebimento, fila de repasse e relatório de conciliação.</p>
        {canManage && <AdminFinancePanel session={session} organizers={organizers} />}
        {!canManage && <p className="muted">Sem permissões de gestão PSP nesta conta — apenas leitura dos repasses fica disponível acima.</p>}
      </section>

      <section className="mp-admin-section" aria-labelledby="live-title">
        <p className="mp-eyebrow">Ativação LIVE</p>
        <h2 id="live-title">KYC / PSP — ativação explícita</h2>
        <p className="muted mp-admin-section-desc">Verificação e ativação LIVE somente via ação explícita gravada na trilha de auditoria — nunca por toggle ou evento.</p>
        {(session.permissions.includes('finance.provider.manage') || session.permissions.includes('kyc.providers.manage')) && (
          <LiveActivationPanel session={session} />
        )}
        {!session.permissions.includes('finance.provider.manage') && !session.permissions.includes('kyc.providers.manage') && (
          <p className="muted">Sem permissão de gestão de provedores nesta conta — o painel de ativação LIVE fica bloqueado.</p>
        )}
      </section>
    </>
  );
}
