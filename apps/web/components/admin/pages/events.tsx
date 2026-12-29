'use client';

import { useAdminData } from '../admin-context';
import { PageHeader } from '../page-header';
import { PagePermission } from '../page-states';
import { EventManager } from '../../event-manager';

export function EventsPage() {
  const { session, organizers } = useAdminData();

  const canRead = session.permissions.includes('events.read.internal');

  if (!canRead) {
    return (
      <>
        <PageHeader eyebrow="Operação" title="Eventos" description="Rascunhos, fila de aprovação, publicação e suspensão." />
        <PagePermission
          title="Eventos"
          reason="Você não tem a permissão events.read.internal — nenhum evento é exibido sem ela."
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="Operação"
        title="Eventos"
        description="Criação de rascunhos, aprovação e publicação — a aprovação técnica aqui não é aprova de repasse financeiro."
      />
      <EventManager session={session} organizers={organizers} />
    </>
  );
}
