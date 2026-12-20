import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PermissionBadges, PublicEventCard, type PublicEventView } from './views';

const event: PublicEventView = {
  id: '7d3ab52c-cf00-4d64-9f51-cff792de01f4',
  title: 'Evento da Homologação de Teste', slug: 'evento-homologacao-de-teste',
  description: 'Registro sintético', startsAt: '2027-06-01T20:00:00Z', endsAt: null,
  timezone: 'America/Sao_Paulo', isFictitious: true,
  category: { code: 'GENERAL', name: 'Eventos em geral' },
  venue: { name: 'Local Homologação', city: 'Goiânia', state: 'GO', countryCode: 'BR' },
};

describe('web views', () => {
  it('renders public event data and the homologação warning without a purchase action', () => {
    const html = renderToStaticMarkup(<PublicEventCard event={event} />);
    expect(html).toContain('Evento da Homologação de Teste');
    expect(html).toContain('Registro de homologação');
    expect(html).toContain('Local Homologação');
    expect(html).toContain('Ver ingressos e disponibilidade');
    expect(html).toContain(`/eventos/${event.slug}`);
    expect(html).not.toContain('Comprar');
    expect(html).not.toContain('<form');
  });

  it('renders effective permissions and escapes untrusted strings', () => {
    const html = renderToStaticMarkup(<PermissionBadges permissions={['events.read.internal', '<img src=x>']} />);
    expect(html).toContain('events.read.internal');
    expect(html).toContain('&lt;img src=x&gt;');
    expect(html).not.toContain('<img src=x>');
    expect(renderToStaticMarkup(<PermissionBadges permissions={[]} />)).toContain('Nenhuma permissão administrativa');
  });
});
