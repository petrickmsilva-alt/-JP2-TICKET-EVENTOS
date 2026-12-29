import type { Metadata } from 'next';
import { MarketingPage } from '../../../components/admin/pages/marketing';

export const metadata: Metadata = {
  title: 'Marketing — Master PlayX',
};

export default function Page() {
  return <MarketingPage />;
}
