import Link from 'next/link';

export interface PublicEventView {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  timezone: string;
  isFictitious: boolean;
  category: { code: string; name: string };
  venue: { name: string; city: string; state: string; countryCode: string };
}

export function PublicEventCard({ event }: { event: PublicEventView }) {
  return (
    <article className="mp-admin-section" data-testid="public-event">
      <div className="badges">
        <span className="badge">{event.category.name}</span>
        {event.isFictitious && <span className="badge warning">Registro de homologação</span>}
      </div>
      <h3 className="mp-ev-title">{event.title}</h3>
      <p>{event.description ?? 'Sem descrição.'}</p>
      <dl className="mp-event-dl">
        <div><dt>Início</dt><dd>{new Date(event.startsAt).toLocaleString('pt-BR')}</dd></div>
        <div><dt>Local</dt><dd>{event.venue.name} — {event.venue.city}/{event.venue.state}</dd></div>
        <div><dt>Fuso</dt><dd>{event.timezone}</dd></div>
      </dl>
      <p><Link href={`/eventos/${encodeURIComponent(event.slug)}`}>Ver ingressos e disponibilidade</Link></p>
      <p className="muted">A disponibilidade é informativa; a reserva e o pagamento são validados novamente pelo servidor.</p>
    </article>
  );
}

export function PermissionBadges({ permissions }: { permissions: string[] }) {
  return (
    <div className="badges" aria-label="Permissões efetivas">
      {permissions.length ? permissions.map((permission) => <span className="badge" key={permission}>{permission}</span>)
        : <span className="muted">Nenhuma permissão administrativa.</span>}
    </div>
  );
}
