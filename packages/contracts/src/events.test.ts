import { describe, expect, it } from 'vitest';
import { createEventSchema } from './events';

const validEvent = {
  organizerId: '2f36bb4d-50f4-4f3c-94f3-e8f48a153cb5',
  categoryCode: 'GENERAL',
  title: 'Evento fictício',
  startsAt: '2027-01-10T20:00:00-03:00',
  salesStartsAt: '2026-12-01T12:00:00-03:00',
  timezone: 'America/Sao_Paulo',
  currencyCode: 'brl',
  venue: {
    name: 'Local fictício', addressSnapshot: {}, city: 'Goiânia', state: 'GO',
    countryCode: 'br', timezone: 'America/Sao_Paulo',
  },
  sectors: [{
    name: 'Única', capacity: 100, sortOrder: 0,
    ticketTypes: [{
      name: 'Inteira', basePriceCents: 5000, minQuantityPerOrder: 1, transferable: false,
      batches: [{ name: 'Lote 1', priceCents: 5000, totalQuantity: 100, salesStartsAt: '2026-12-01T12:00:00-03:00' }],
    }],
  }],
};

describe('event contracts', () => {
  it('accepts integer money and normalizes currency', () => {
    const result = createEventSchema.parse(validEvent);
    expect(result.currencyCode).toBe('BRL');
    expect(result.venue.countryCode).toBe('BR');
  });

  it('rejects fractional money and an empty catalog', () => {
    expect(createEventSchema.safeParse({ ...validEvent, sectors: [] }).success).toBe(false);
    const fractional = structuredClone(validEvent);
    fractional.sectors[0]!.ticketTypes[0]!.batches[0]!.priceCents = 10.5;
    expect(createEventSchema.safeParse(fractional).success).toBe(false);
  });
});
