'use client';

import { useEffect, useState } from 'react';
import { trackConversion } from '../lib/conversion';

interface EventShareProps {
  slug: string;
  title: string;
}

/**
 * Share links for the public event page. The URL carries the current UTM
 * parameters through the share so campaigns keep attribution when spreading.
 */
export function EventShare({ slug, title }: EventShareProps) {
  const [copied, setCopied] = useState(false);
  const [shareUrl, setShareUrl] = useState('');

  useEffect(() => {
    setShareUrl(`${window.location.origin}/eventos/${slug}${window.location.search}`);
  }, [slug]);

  const text = encodeURIComponent(`${title} — conheça o evento`);
  const url = encodeURIComponent(shareUrl);
  const whatsapp = `https://wa.me/?text=${text}%20${url}`;
  const facebook = `https://www.facebook.com/sharer/sharer.php?u=${url}`;
  const x = `https://twitter.com/intent/tweet?url=${url}&text=${text}`;
  const telegram = `https://t.me/share/url?url=${url}&text=${text}`;

  function trackShare() {
    trackConversion(slug, 'share', `/eventos/${slug}`);
  }

  async function copyLink() {
    if (!shareUrl) return;
    trackShare();
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_500);
    } catch {
      // Clipboard may be unavailable (permissions, non-secure context).
    }
  }

  if (!shareUrl) return null;

  return <section className="mp-info-panel" aria-labelledby="share-title">
    <h2 id="share-title">Compartilhe o evento</h2>
    <p className="muted">Campanhas rastreáveis: a URL preserva os parâmetros da campanha ao compartilhar.</p>
    <div className="mp-organizer-actions">
      <a className="mp-btn" href={whatsapp} target="_blank" rel="noopener noreferrer nofollow" onClick={trackShare}>WhatsApp</a>
      <a className="mp-btn secondary" href={facebook} target="_blank" rel="noopener noreferrer nofollow" onClick={trackShare}>Facebook</a>
      <a className="mp-btn secondary" href={x} target="_blank" rel="noopener noreferrer nofollow" onClick={trackShare}>X</a>
      <a className="mp-btn secondary" href={telegram} target="_blank" rel="noopener noreferrer nofollow" onClick={trackShare}>Telegram</a>
      <button type="button" className="mp-btn secondary" onClick={copyLink}>{copied ? 'Link copiado' : 'Copiar link'}</button>
    </div>
  </section>;
}
