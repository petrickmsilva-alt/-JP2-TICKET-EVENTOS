import type { Metadata } from 'next';
import { FinancePage } from '../../../components/admin/pages/finance';

export const metadata: Metadata = {
  title: 'Financeiro — Master PlayX',
};

export default function Page() {
  return <FinancePage />;
}
