import type { Metadata } from 'next';
import { RoadmapPage } from '../../../components/admin/pages/roadmap';

export const metadata: Metadata = {
  title: 'Roadmap — Master PlayX',
};

export default function Page() {
  return <RoadmapPage />;
}
