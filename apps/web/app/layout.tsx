import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { MpHeader } from '../components/premium/mp-header';
import { MpFooter } from '../components/premium/mp-footer';
import './globals.css';
import './premium.css';

const origin = process.env.WEB_ORIGIN ?? process.env.APP_ORIGIN ?? 'http://localhost:3000';

export const metadata: Metadata = {
  metadataBase: new URL(origin),
  title: {
    default: 'Master PlayX · Experiências que movimentam pessoas',
    template: '%s · Master PlayX',
  },
  description: 'Descubra corridas, shows, festivais, congressos e experiências. Inscrição simples, checkout protegido e marca profissional.',
  applicationName: 'Master PlayX',
  alternates: { canonical: '/' },
  openGraph: {
    type: 'website',
    locale: 'pt_BR',
    url: '/',
    siteName: 'Master PlayX',
    title: 'Master PlayX · Experiências que movimentam pessoas',
    description: 'Descubra corridas, shows, festivais, congressos e experiências. Inscrição simples, checkout protegido e marca profissional.',
    images: [{ url: '/media/brand/masterplayx-hero.jpg', width: 1672, height: 941, alt: 'Master PlayX — experiências que movimentam pessoas' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Master PlayX · Experiências que movimentam pessoas',
    description: 'Descubra corridas, shows, festivais, congressos e experiências.',
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  themeColor: '#0c0f16',
  colorScheme: 'dark',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="pt-BR">
      <body className="mp">
        <MpHeader />
        <div className="mp-root">{children}</div>
        <MpFooter />
      </body>
    </html>
  );
}
