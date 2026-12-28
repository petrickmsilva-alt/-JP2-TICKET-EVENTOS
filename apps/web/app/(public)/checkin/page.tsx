import type { Metadata } from 'next';
import { CheckinPanel } from '../../../components/checkin-panel';

export const metadata: Metadata = {
  title: 'Check-in e registro de entrada',
  description: 'Validação de ingressos por QR Code e registro de entrada operacional.',
  robots: { index: false, follow: false },
};

export default function CheckinPage() {
  return <CheckinPanel />;
}
