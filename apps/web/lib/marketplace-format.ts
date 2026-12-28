/** Shared, pure formatting helpers for public catalog surfaces. */
import type { PublicEventSummary } from './marketplace';

export function eventDate(iso: string, withTime = false): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString(withTime ? 'pt-BR' : 'pt-BR', {
      timeZone: 'America/Sao_Paulo',
      ...(withTime ? { dateStyle: 'full', timeStyle: 'short' } : { dateStyle: 'full' }),
    });
  } catch {
    return '';
  }
}

export function eventShortDate(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'short' });
  } catch {
    return '';
  }
}

export function priceLabel(event: PublicEventSummary): string {
  if (event.salePhase === 'sold_out') return 'Esgotado';
  if (event.salePhase === 'closed') return 'Encerrado';
  if (event.salePhase === 'pre_sale') return 'Pré-venda';
  if (event.minPriceCents <= 0 && event.availableQuantity > 0) return 'Grátis';
  return `A partir de R$ ${(event.minPriceCents / 100).toFixed(2).replace('.', ',')}`;
}

export function availabilityLabel(event: PublicEventSummary): string {
  if (event.salePhase === 'sold_out' || event.salePhase === 'closed') return 'Inscrições encerradas';
  if (event.availableQuantity <= 0) return 'Inscrições esgotadas';
  if (event.availableQuantity <= 5) return `Últimas ${event.availableQuantity} vagas`;
  return `${event.availableQuantity} vagas disponíveis`;
}

export function salePhaseLabel(event: PublicEventSummary): string {
  switch (event.salePhase) {
    case 'pre_sale': return 'Pré-venda';
    case 'sold_out': return 'Esgotado';
    case 'closed': return 'Encerrado';
    default: return event.isFeatured ? 'Em destaque' : 'Disponível';
  }
}
