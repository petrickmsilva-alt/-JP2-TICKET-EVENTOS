'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { MpBrand } from './mp-brand';

/**
 * Primary site header. All links point to real, reachable routes or anchors
 * on this site — nothing is dead, nothing invented. Category links use the
 * canonical codes from the Master PlayX seed catalog.
 */
const NAV_LINKS = [
  { href: '/', label: 'Início' },
  { href: '/#catalogo', label: 'Explorar eventos' },
  { href: '/categorias/ESPORTES', label: 'Corridas e esportes' },
  { href: '/categorias/SHOWS', label: 'Shows e festivais' },
  { href: '/categorias/CONGRESSOS', label: 'Congressos' },
  { href: '/categorias/EXPERIENCIAS', label: 'Experiências' },
] as const;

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
          </nav>
          <div className="mp-header-actions">
            <Link className="mp-nav-organizer" href="/organizador">Para organizadores</Link>
            <Link className="mp-nav-cta" href="/admin">Entrar</Link>
          </div>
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
          <Link href="/organizador" onClick={() => setOpen(false)}>Para organizadores</Link>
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
