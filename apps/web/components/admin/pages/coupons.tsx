'use client';

import { useAdminData } from '../admin-context';
import { PageHeader } from '../page-header';
import { PagePermission } from '../page-states';
import { CouponsPanel } from '../../coupons-panel';

export function CouponsPage() {
  const { session, organizers } = useAdminData();

  const canRead = session.permissions.includes('coupons.read.internal');

  if (!canRead) {
    return (
      <>
        <PageHeader eyebrow="Operação" title="Cupons" description="Cupons de plataforma e de organizador — catálogo e ativação." />
        <PagePermission
          title="Cupons"
          reason="Você não tem a permissão coupons.read.internal — cupons não são exibidos sem ela."
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="Operação"
        title="Cupons"
        description="Criação, ativação e desativação de cupons. Leitura e escrita respeitam as permissões efetivas da sessão."
      />
      <CouponsPanel session={session} organizers={organizers} />
    </>
  );
}
