import type { Metadata } from 'next';
import { CouponsPage } from '../../../components/admin/pages/coupons';

export const metadata: Metadata = {
  title: 'Cupons — Master PlayX',
};

export default function Page() {
  return <CouponsPage />;
}
