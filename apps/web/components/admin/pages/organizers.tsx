'use client';

import { useAdminData } from '../admin-context';
import { PageHeader } from '../page-header';
import { PageLoading, PageEmpty, PageError, PagePermission } from '../page-states';

export function OrganizersPage() {
  const { session, organizers, dataError, retryData, dataLoading } = useAdminData();

  const canRead = session.permissions.includes('organizers.read');

  if (!canRead) {
    return (
      <>
        <PageHeader eyebrow="Operação" title="Organizadores" description="Validação, homologação e escopo de organizadores." />
        <PagePermission
          title="Organizadores"
          reason="Você não tem a permissão organizers.read — o servidor recusa a leitura desta lista e nenhuma linha é exibida."
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="Operação"
        title="Organizadores"
        description="Apenas organizadores aprovados podem criar eventos; os demais permanecem bloqueados na criação."
      />
      {dataLoading && organizers.length === 0 ? (
        <PageLoading />
      ) : dataError ? (
        <PageError message={dataError} onRetry={() => void retryData()} />
      ) : organizers.length === 0 ? (
        <PageEmpty title="Nenhum organizador no escopo" description="Organizadores aprovados ou em homologação aparecerão aqui conforme o servidor os retornar — nada é inventado." />
      ) : (
        <div className="mp-table-wrap">
          <table className="mp-table">
            <thead>
              <tr><th>Organizador</th><th>Status</th><th>Versão</th></tr>
            </thead>
            <tbody>
              {organizers.map((item) => (
                <tr key={item.id}>
                  <td>
                    {item.tradeName ?? item.legalName}
                    {item.isFictitious && <span className="badge">homologação</span>}
                  </td>
                  <td>{item.status}</td>
                  <td>{item.version}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
