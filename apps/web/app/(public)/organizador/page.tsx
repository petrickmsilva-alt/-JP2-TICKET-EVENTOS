import type { Metadata } from 'next';
import { OrganizerPortal } from '../../../components/organizer-portal';

export const metadata: Metadata = {
  title: 'Área do organizador',
  description: 'Publique eventos, gerencie lotes, acompanhe pedidos e fale com seu público.',
  alternates: { canonical: '/organizador' },
};

export default function OrganizerPage() {
  return <OrganizerPortal />;
}
