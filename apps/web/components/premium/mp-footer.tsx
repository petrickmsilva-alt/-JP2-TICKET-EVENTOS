import Link from 'next/link';
import { MpBrand } from './mp-brand';

const COLS: { title: string; links: { href: string; label: string }[] }[] = [
  {
    title: 'Explorar',
    links: [
      { href: '/', label: 'Catálogo de eventos' },
      { href: '/#categorias', label: 'Categorias' },
      { href: '/categorias/ESPORTES', label: 'Corridas e esportes' },
      { href: '/categorias/SHOWS', label: 'Shows e festivais' },
    ],
  },
  {
    title: 'Organizadores',
    links: [
      { href: '/organizador', label: 'Área do organizador' },
    ],
  },
  {
    title: 'Suporte',
    links: [
      { href: '/admin', label: 'Entrar na plataforma' },
      { href: '/pedidos', label: 'Meus pedidos' },
      { href: '/ingressos', label: 'Meus ingressos' },
      { href: '/favoritos', label: 'Meus favoritos' },
    ],
  },
];

/** Footer with only real, reachable links. No social posts or fake pages. */
export function MpFooter() {
  const year = new Date().getFullYear();
  return (
    <footer className="mp-footer" aria-label="Rodapé">
      <div className="mp-footer-inner">
        <div className="mp-footer-brand">
          <MpBrand compact ariaLabel="Master PlayX — Página inicial" />
          <p>Master PlayX — experiências que movimentam pessoas. Plataforma de descoberta, inscrição e venda de ingressos.</p>
        </div>
        {COLS.map((col) => (
          <nav key={col.title} aria-label={col.title}>
            <h3>{col.title}</h3>
            <ul>
              {col.links.map((link) => <li key={link.href}><Link href={link.href}>{link.label}</Link></li>)}
            </ul>
          </nav>
        ))}
      </div>
      <div className="mp-footer-bottom">
        <div className="mp-footer-bottom-inner">
          <span>© {year} Master PlayX · Goiânia, Brasil</span>
          <span>Homologação · pagamentos concretizados apenas em produção autorizada</span>
        </div>
      </div>
    </footer>
  );
}
