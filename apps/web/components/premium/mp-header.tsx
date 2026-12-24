'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { MpBrand } from './mp-brand';

const NAV_LINKS = [
  { href: '/#catalogo', label: 'Explorar eventos' },
  { href: '/#categorias', label: 'Categorias' },
  { href: '/#como-funciona', label: 'Como funciona' },
  { href: '/#organizadores', label: 'Organizadores' },
] as const;

/** Premium site header: brand, main nav, organizer area and Entrar. */
export function MpHeader() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    const onResize = () => { if (window.innerWidth > 900) setOpen(false); };
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      document.body.style.overflow = '';
    };
  }, [open]);

  return (
    <>
      <header className="mp-header">
        <div className="mp-header-inner">
          <MpBrand />
          <nav className="mp-nav" aria-label="Navegação principal">
            {NAV_LINKS.map((link) => <Link key={link.href} href={link.href}>{link.label}</Link>)}
            <Link className="mp-nav-cta" href="/organizador">Área do organizador</Link>
          </nav>
          <Link className="mp-nav-cta" href="/admin">Entrar</Link>
          <button
            type="button"
            className="mp-menu-btn"
            aria-expanded={open}
            aria-controls="mp-mobile-menu"
            onClick={() => setOpen((value) => !value)}
          >
            {open ? '✕ Fechar' : '☰ Menu'}
          </button>
        </div>
        <nav id="mp-mobile-menu" className={`mp-mobile-menu${open ? ' is-open' : ''}`} aria-label="Menu móvel">
          {NAV_LINKS.map((link) => (
            <Link key={link.href} href={link.href} onClick={() => setOpen(false)}>{link.label}</Link>
          ))}
          <Link href="/organizador" onClick={() => setOpen(false)}>Área do organizador</Link>
          <Link href="/admin" onClick={() => setOpen(false)}>Entrar</Link>
        </nav>
      </header>
      <div
        className={`mp-backdrop${open ? ' is-open' : ''}`}
        onClick={() => setOpen(false)}
        aria-hidden="true"
      />
    </>
  );
}
