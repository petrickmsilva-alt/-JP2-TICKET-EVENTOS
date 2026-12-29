'use client';

import { useAdminData } from '../admin-context';
import { PageHeader } from '../page-header';
import { OnboardingPanel } from '../../onboarding-panel';
import { CrmPanel } from '../../crm/crm-panel';

export function CrmPage() {
  const { session } = useAdminData();

  return (
    <>
      <PageHeader
        eyebrow="Operação"
        title="CRM e onboarding"
        description="Aprovações de onboarding de organizadores e as operações CRM da plataforma — cada seção respeita as permissões efetivas."
      />
      <OnboardingPanel session={session} />
      <CrmPanel session={session} />
    </>
  );
}
