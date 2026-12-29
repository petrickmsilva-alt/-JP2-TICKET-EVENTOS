import type { Metadata } from 'next';
import { SecurityPage } from '../../../components/admin/pages/security';

export const metadata: Metadata = {
  title: 'Segurança — Master PlayX',
};

export default function Page() {
  return <SecurityPage />;
}
