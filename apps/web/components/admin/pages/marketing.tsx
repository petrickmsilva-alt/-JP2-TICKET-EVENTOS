'use client';

import { useAdminData } from '../admin-context';
import { PageHeader } from '../page-header';
import { PagePermission } from '../page-states';
import { MarketingPanel } from '../../marketing-panel';

export function MarketingPage() {
  const { session, events } = useAdminData();

  const canRead = session.permissions.includes('marketing.campaigns.read');

  if (!canRead) {
    return (
      <>
        <PageHeader eyebrow="Operação" title="Marketing" description="Campanhas, templates e segmentos do catálogo de marketing." />
        <PagePermission
          title="Marketing"
          reason="Você não tem a permissão marketing.campaigns.read — nenhuma campanha é exibida sem ela."
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="Operação"
        title="Marketing"
        description="Campanhas e promoções ligadas aos eventos do escopo — leitura e gestão respeitam o escopo efetivo."
      />
      <MarketingPanel session={session} events={events} />
    </>
  );
}
