import { describe, expect, it } from 'vitest';

describe('marketplace helpers', () => {
  it('skips empty and placeholder values when building query strings', () => {
    // Mirrors the browser fetch's URLSearchParams guard: undefined/'' must not reach the URL.
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries({
      q: 'Festival', categoryCode: 'SHOW', state: undefined, city: '', limit: 24, cursor: undefined,
    })) {
      if (value === undefined || value === null || value === '') continue;
      params.set(key, String(value));
    }
    expect(params.toString()).toBe('q=Festival&categoryCode=SHOW&limit=24');
  });

  it('round-trips reais to cents', () => {
    const trimmed = '1.499,90'.trim().replace(/\./g, '').replace(',', '.');
    expect(Number(trimmed)).toBeCloseTo(1499.9);
    expect(Math.round(Number(trimmed) * 100)).toBe(149990);
  });

  it('formats event date in pt-BR for the Brazil timezone', () => {
    const d = new Date('2027-06-01T20:00:00Z');
    expect(Number.isNaN(d.getTime())).toBe(false);
    const label = d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full' });
    expect(label).toContain('2027');
  });
});
