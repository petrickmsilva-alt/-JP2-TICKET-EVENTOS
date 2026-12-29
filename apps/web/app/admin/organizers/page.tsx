import type { Metadata } from 'next';
import { OrganizersPage } from '../../../components/admin/pages/organizers';

export const metadata: Metadata = {
  title: 'Organizadores — Master PlayX',
};

export default function Page() {
  return <OrganizersPage />;
}
