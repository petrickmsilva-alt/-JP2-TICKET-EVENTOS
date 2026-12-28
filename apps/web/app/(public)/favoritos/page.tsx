import type { Metadata } from 'next';
import Link from 'next/link';
import { FavoritesList } from '../../../components/favorites-list';

export const metadata: Metadata = {
  title: 'Favoritos',
  robots: { index: false, follow: false },
  description: 'Seus eventos salvos na Vitrine Pública.',
};

export default function FavoritesPage() {
  return <main className="container">
    <nav className="actions" aria-label="Navegação"><Link href="/">Catálogo</Link></nav>
    <header className="hero">
      <p className="eyebrow">VITRINE · SEUS EVENTOS</p>
      <h1>Favoritos</h1>
      <p>Eventos que você marcou para acompanhar.</p>
    </header>
    <FavoritesList />
  </main>;
}
