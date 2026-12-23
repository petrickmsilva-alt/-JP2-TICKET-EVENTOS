import type { Metadata } from 'next';
import { PublicCatalog } from '../components/public-catalog';

export const metadata: Metadata = {
  title: 'Eventos e ingressos',
  description: 'Encontre e reserve ingressos para shows, corridas, congressos, festas e experiências.',
};

export default function HomePage() {
  return <PublicCatalog />;
}
