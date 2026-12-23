import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'Masterplay · Ingressos e operação de eventos',
    template: '%s · Masterplay',
  },
  description: 'Checkout Pix em ambiente de teste, pedidos, ingressos e operação de eventos da Masterplay.',
  applicationName: 'Masterplay · Master PlayX Eventos',
  robots: { index: true, follow: true },
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <html lang="pt-BR"><body>{children}</body></html>;
}
