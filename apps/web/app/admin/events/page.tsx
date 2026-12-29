import type { Metadata } from 'next';
import { EventsPage } from '../../../components/admin/pages/events';

export const metadata: Metadata = {
  title: 'Eventos — Master PlayX',
};

export default function Page() {
  return <EventsPage />;
}
