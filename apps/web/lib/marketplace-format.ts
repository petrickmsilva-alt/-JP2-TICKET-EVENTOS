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

export interface SaleStatus {
  key: 'pre_sale' | 'selling' | 'closed';
  title: string;
  detail: string;
}

/**
 * Honest sale-window status for a public event, derived from the event's
 * own sale dates (no invented availability). Uses the same semantics as the
 * checkout gate: sales are open when `now >= salesStartsAt` and (no end or
 * now <= salesEndsAt) and the event has not started yet.
 */
export function saleStatus(
  event: { salesStartsAt: string; salesEndsAt: string | null; startsAt: string },
  now: Date = new Date(),
): SaleStatus {
  const salesStart = new Date(event.salesStartsAt);
  const salesEnd = event.salesEndsAt ? new Date(event.salesEndsAt) : null;
  const startsAt = new Date(event.startsAt);
  const fmt = (date: Date) =>
    Number.isNaN(date.getTime())
      ? '?'
      : date.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full', timeStyle: 'short' });

  if (Number.isNaN(startsAt.getTime()) || now >= startsAt) {
    return { key: 'closed', title: 'Vendas encerradas', detail: 'O evento já aconteceu — não há reservas abertas.' };
  }
  if (Number.isNaN(salesStart.getTime())) {
    return { key: 'pre_sale', title: 'Vendas ainda não abriram', detail: 'As datas de venda não foram informadas — consulte a página do evento antes de reservar.' };
  }
  if (now < salesStart) {
    return { key: 'pre_sale', title: 'Vendas ainda não abriram', detail: `As vendas abrem em ${fmt(salesStart)}.` };
  }
  if (salesEnd && !Number.isNaN(salesEnd.getTime()) && now > salesEnd) {
    return { key: 'closed', title: 'Vendas encerradas', detail: `As vendas para este evento encerram em ${fmt(salesEnd)}.` };
  }
  return { key: 'selling', title: 'Vendas abertas', detail: 'As vendas estão abertas — a reserva só é confirmada pelo servidor.' };
}
