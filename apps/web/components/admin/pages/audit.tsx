'use client';

import { useState, type FormEvent } from 'react';
import { useAdminData } from '../admin-context';
import { PageHeader } from '../page-header';
import { PageLoading, PageError, PageEmpty, PagePermission } from '../page-states';
import { apiFetch } from '../../../lib/api';
import { adminErrorMessage } from '../../../lib/admin-errors';

interface AuditView {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  correlationId: string;
  createdAt: string;
}

export function AuditPage() {
  const { session } = useAdminData();
  const canRead = session.permissions.includes('audit.read');

  const [auditType, setAuditType] = useState('event');
  const [auditId, setAuditId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [audit, setAudit] = useState<AuditView[] | null>(null);

  async function loadAudit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null);
    try {
      const query = new URLSearchParams({ limit: '50' });
      if (auditType) query.set('entityType', auditType);
      if (auditId) query.set('entityId', auditId);
      setAudit(await apiFetch<AuditView[]>(`/audit?${query.toString()}`));
    } catch (reason) {
      setError(adminErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  if (!canRead) {
    return (
      <>
        <PageHeader eyebrow="Governança" title="Auditoria" description="Trilha imutável de eventos." />
        <PagePermission
          title="Auditoria"
          reason="Você não tem a permissão audit.read — a trilha de auditoria exige leitura explícita."
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow="Governança"
        title="Auditoria"
        description="Leitores operacionais devem informar tipo e ID da entidade. O master pode deixar os filtros vazios."
      />
      <form onSubmit={loadAudit} className="mp-form-grid" aria-label="Filtros de auditoria">
        <label>Tipo<input value={auditType} onChange={(e) => setAuditType(e.target.value)} /></label>
        <label>ID da entidade<input placeholder="UUID (obrigatório para operador)" value={auditId} onChange={(e) => setAuditId(e.target.value)} /></label>
        <button disabled={busy} type="submit">Carregar auditoria</button>
      </form>
      {busy && <PageLoading />}
      {error && <PageError message={error} />}
      {!busy && !error && audit === null && (
        <p className="muted">Informe os filtros e carregue a trilha.</p>
      )}
      {!busy && !error && audit !== null && audit.length === 0 && (
        <PageEmpty title="Nenhuma entrada na trilha" description="Nenhum evento encontrado para os filtros informados." />
      )}
      {!busy && !error && audit !== null && audit.length > 0 && (
        <ul className="audit-list" aria-label="Entradas de auditoria">
          {audit.map((item) => (
            <li key={item.id}>
              <strong>{item.action}</strong>
              <span>{item.entityType} · {item.entityId ?? 'sem ID'}</span>
              <small>{item.correlationId} · {new Date(item.createdAt).toLocaleString('pt-BR')}</small>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
