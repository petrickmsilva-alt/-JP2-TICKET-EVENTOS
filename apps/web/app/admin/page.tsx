import type { Metadata } from 'next';
import { DashboardPage } from '../../components/admin/pages/dashboard';

export const metadata: Metadata = {
  title: 'Visão geral — Master PlayX',
};

export default function AdminPage() {
  return <DashboardPage />;
}
