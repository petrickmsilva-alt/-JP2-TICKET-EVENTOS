import Link from 'next/link';

/**
 * Premium "Como funciona" + organizer CTA + institutional quote.
 * Server-rendered copy; no fake testimonials, no invented numbers beyond what
 * the API actually tells us. It stays honest about the homologação.
 */
export function MpInstitutional() {
  return (
    <section className="mp-section" id="como-funciona" aria-labelledby="mp-institutional-title">
      <p className="mp-eyebrow">Como funciona</p>
      <h2 id="mp-institutional-title">Do cartaz à experiência</h2>
      <p>
        A Master PlayX é a vitrine onde organizadores divulgam eventos e público compra
        ingressos — sem complicar a missão de vender entrada, mas mostrando a força de quem
        organiza. Três passos simples:
      </p>
      <ol style={{ paddingLeft: '1.2em', color: '#d9d4c7', lineHeight: 1.9 }}>
        <li><strong style={{ color: 'var(--mp-ink)' }}>Publique</strong> — crie o evento com data, local, lotes e regras.</li>
        <li><strong style={{ color: 'var(--mp-ink)' }}>Distribua</strong> — a marca Master PlayX leva sua vitrine a todo o público.</li>
        <li><strong style={{ color: 'var(--mp-ink)' }}>Gerencie</strong> — ingressos, check-in, pedidos e relatórios em um só lugar.</li>
      </ol>
    </section>
  );
}

export function MpOrganizersCta() {
  return (
    <section className="mp-section" id="organizadores" aria-labelledby="mp-organizer-title">
      <div className="mp-split">
        <div className="mp-panel mp-panel--cta">
          <p className="mp-eyebrow">Área do organizador</p>
          <h2 id="mp-organizer-title">Publique eventos e gerencie tudo de um lugar</h2>
          <p>
            Crie e publique o evento, configure lotes e ingressos, acompanhe pedidos em tempo real e
            fale com o público por uma marca profissional.
          </p>
          <ul>
            <li>Publicar eventos com lotes e precificação dinâmica.</li>
            <li>Relatórios de vendas, check-in e auditoria completa.</li>
            <li>Controle de acesso por organizador e isolamento multi-tenant.</li>
          </ul>
          <div className="mp-panel-action">
            <Link className="mp-btn" href="/organizador">Entrar na área do organizador</Link>
          </div>
        </div>
        <figure className="mp-quote">
          <img
            className="mp-quote-logo"
            src="/media/brand/masterplayx-logo.webp"
            alt=""
            width={1200}
            height={630}
            loading="lazy"
            decoding="async"
            sizes="220px"
          />
          <blockquote>
            “Experiências que <em>movimentam</em> pessoas.”
          </blockquote>
          <figcaption style={{ color: 'var(--mp-muted)', fontSize: '0.92rem', marginTop: 14 }}>
            A proposta Master PlayX — pôr a marca do organizador ao lado da experiência que movimenta uma cidade.
          </figcaption>
        </figure>
      </div>
    </section>
  );
}
