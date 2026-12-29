import type { Metadata } from 'next';
import { CrmPage } from '../../../components/admin/pages/crm';

export const metadata: Metadata = {
  title: 'CRM e onboarding — Master PlayX',
};

export default function Page() {
  return <CrmPage />;
}
