import type { Metadata } from 'next';
import { Jp2App } from '../../components/jp2-app';

export const metadata: Metadata = {
  title: 'Plataforma Master PlayX',
  robots: { index: false, follow: false },
  alternates: { canonical: '/admin' },
};

export default function AdminPage() {
  return <Jp2App />;
}
