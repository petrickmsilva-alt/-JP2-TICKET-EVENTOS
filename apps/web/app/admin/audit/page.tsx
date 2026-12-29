import type { Metadata } from 'next';
import { AuditPage } from '../../../components/admin/pages/audit';

export const metadata: Metadata = {
  title: 'Auditoria — Master PlayX',
};

export default function Page() {
  return <AuditPage />;
}
