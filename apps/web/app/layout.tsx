import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Masterplay · Ingressos e operação de eventos',
  description: 'Checkout Pix em ambiente de teste, pedidos, ingressos e operação de eventos da Masterplay.',
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <html lang="pt-BR"><body>{children}</body></html>;
}
