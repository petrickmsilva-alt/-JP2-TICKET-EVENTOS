import Link from 'next/link';
import type { PublicEventSummary } from '../lib/marketplace';

function eventDate(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('pt-BR', { dateStyle: 'full' });
  } catch { return ''; }
}

function priceLabel(event: PublicEventSummary): string {
  if (event.minPriceCents <= 0 && event.availableQuantity > 0) return 'Gratuito';
  if (event.salePhase === 'pre_sale') return 'Pré-venda';
  if (event.salePhase === 'sold_out') return 'Esgotado';
  if (event.salePhase === 'closed') return 'Encerrado';
  return `A partir de R$ ${(event.minPriceCents / 100).toFixed(2).replace('.', ',')}`;
}

/** Server-rendered “Em evidência” strip — featured events, SSR-friendly. */
export function FeaturedStrip({ events }: { events: PublicEventSummary[] }) {
  if (!events.length) return null;
  return (
    <section className="featured-strip" aria-labelledby="featured-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Vitrine em destaque</p>
          <h2 id="featured-title">Eventos em evidência</h2>
        </div>
        <span className="muted">Destaques patrocinados ou selecionados pelo cadastro</span>
      </div>
      <div className="featured-grid">
        {events.map((event) => (
          <Link key={event.id} className="event-card featured" href={`/eventos/${event.slug}`}>
            <p className="eyebrow">{event.isFictitious ? 'HOMOLOGAÇÃO · ' : ''}{event.category.name}</p>
            <h3>{event.title}</h3>
            <p className="muted">{eventDate(event.startsAt)} · {event.venue.city}/{event.venue.state}</p>
            <p className="eyebrow">{priceLabel(event)}</p>
            <span className="eyebrow">Garantir ingresso →</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
