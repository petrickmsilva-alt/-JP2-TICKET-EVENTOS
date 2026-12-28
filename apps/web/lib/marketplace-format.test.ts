import { describe, expect, it } from 'vitest';
import type { PublicEventSummary } from './marketplace';
import { availabilityLabel, eventDate, eventShortDate, priceLabel, salePhaseLabel } from './marketplace-format';

const base: PublicEventSummary = {
  id: 'evt-1',
  title: 'Corrida de Teste',
  slug: 'corrida-de-teste',
  description: null,
  ageRating: null,
  startsAt: '2027-02-06T15:00:00.000Z',
  endsAt: null,
  salesStartsAt: '2027-01-15T00:00:00.000Z',
  salesEndsAt: null,
  timezone: 'America/Sao_Paulo',
  currencyCode: 'BRL',
  isFictitious: false,
  isFeatured: false,
  category: { code: 'ESPORTES', name: 'Esportes e corridas' },
  venue: { name: 'Arena', city: 'Goiânia', state: 'GO', countryCode: 'BR', timezone: 'America/Sao_Paulo' },
  organizer: { id: 'org-1', name: 'Master PlayX', tradeName: null },
  minPriceCents: 15000,
  maxPriceCents: 25000,
  availableQuantity: 120,
  free: false,
  salePhase: 'selling',
} as PublicEventSummary;

describe('marketplace format helpers', () => {
  it('eventDate renders a localized full date', () => {
    const label = eventDate('2027-02-06T15:00:00.000Z');
    expect(label).toContain('2027');
    expect(label.length).toBeGreaterThan(5);
  });

  it('eventShortDate abbreviates the month', () => {
    const label = eventShortDate('2027-02-06T15:00:00.000Z');
    expect(label).toMatch(/06/);
    expect(label.toLowerCase()).toMatch(/fev/);
  });

  it('eventDate returns empty string for invalid input', () => {
    expect(eventDate('not-a-date')).toBe('');
    expect(eventShortDate('')).toBe('');
  });

  it('priceLabel shows sold/closed/pre_sale/free/starting-price states', () => {
    expect(priceLabel({ ...base, salePhase: 'sold_out', minPriceCents: 100 })).toBe('Esgotado');
    expect(priceLabel({ ...base, salePhase: 'closed' })).toBe('Encerrado');
    expect(priceLabel({ ...base, salePhase: 'pre_sale' })).toBe('Pré-venda');
    expect(priceLabel({ ...base, free: true, minPriceCents: 0, availableQuantity: 10 })).toBe('Grátis');
    expect(priceLabel(base)).toBe('A partir de R$ 150,00');
  });

  it('availabilityLabel handles closed/zero/low/plentiful states', () => {
    expect(availabilityLabel({ ...base, salePhase: 'sold_out' })).toBe('Inscrições encerradas');
    expect(availabilityLabel({ ...base, availableQuantity: 0 })).toBe('Inscrições esgotadas');
    expect(availabilityLabel({ ...base, availableQuantity: 3 })).toBe('Últimas 3 vagas');
    expect(availabilityLabel(base)).toBe('120 vagas disponíveis');
  });

  it('salePhaseLabel reflects highlight and default states', () => {
    expect(salePhaseLabel({ ...base, salePhase: 'pre_sale' })).toBe('Pré-venda');
    expect(salePhaseLabel({ ...base, salePhase: 'sold_out' })).toBe('Esgotado');
    expect(salePhaseLabel({ ...base, isFeatured: true, salePhase: 'selling' })).toBe('Em destaque');
    expect(salePhaseLabel(base)).toBe('Disponível');
  });
});
