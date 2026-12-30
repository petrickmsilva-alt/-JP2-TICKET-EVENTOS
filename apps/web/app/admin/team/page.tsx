import type { Metadata } from 'next';
import { TeamPage } from '../../../components/admin/pages/team';

export const metadata: Metadata = {
  title: 'Equipe — Master PlayX',
};

export default function Page() {
  return <TeamPage />;
}
