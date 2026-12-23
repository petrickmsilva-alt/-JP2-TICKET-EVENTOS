'use client';

import { useCallback, useEffect, useState } from 'react';
import { crmApi, type BuyerSummary, type BuyerProfile } from '../../lib/crm';
import { Section, ErrorBox, Loading, Empty, money, dateTime, BadgeTone } from './shared';

function BuyerProfileCard({ buyerId }: { buyerId: string }) {
  const [profile, setProfile] = useState<BuyerProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let active = true;
    setLoading(true); setError(null);
    crmApi.buyerProfile(buyerId)
      .then((result) => { if (active) setProfile(result); })
      .catch((reason) => { if (active) setError(reason); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [buyerId]);

  if (loading) return <p className="muted">Carregando perfil…</p>;
  if (error) return <ErrorBox error={error} />;
  if (!profile) return null;

  return (
    <div>
      <div className="section-heading">
        <div><h3 style={{ margin: 0 }}>{profile.fullName ?? '—'}</h3><p className="muted" style={{ margin: '2px 0 0' }}>{profile.email ?? '—'} · {profile.status ?? '—'} · desde {dateTime(profile.createdAt)}</p></div>
        {profile.unsubscribed && <span className="badge warning">Descadastrado / suprimido</span>}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 10, margin: '12px 0' }}>
        <div className="card" style={{ margin: 0, padding: 12 }}><p className="muted" style={{ margin: 0, fontSize: '.72rem', textTransform: 'uppercase' }}>Pedidos pagos</p><p style={{ margin: '4px 0 0', fontSize: '1.25rem', fontWeight: 800 }}>{profile.orders.paid}</p></div>
        <div className="card" style={{ margin: 0, padding: 12 }}><p className="muted" style={{ margin: 0, fontSize: '.72rem', textTransform: 'uppercase' }}>Total gasto</p><p style={{ margin: '4px 0 0', fontSize: '1.25rem', fontWeight: 800 }}>{money(profile.orders.totalSpentCents)}</p></div>
        <div className="card" style={{ margin: 0, padding: 12 }}><p className="muted" style={{ margin: 0, fontSize: '.72rem', textTransform: 'uppercase' }}>Recompra</p><p style={{ margin: '4px 0 0', fontSize: '1.25rem', fontWeight: 800 }}>{profile.orders.repurchase ? 'Sim' : 'Não'}</p></div>
        <div className="card" style={{ margin: 0, padding: 12 }}><p className="muted" style={{ margin: 0, fontSize: '.72rem', textTransform: 'uppercase' }}>Ingressos emitidos</p><p style={{ margin: '4px 0 0', fontSize: '1.25rem', fontWeight: 800 }}>{profile.tickets.issued}</p></div>
      </div>
      {profile.orders.recent.length > 0 && <>
        <h4 style={{ margin: '10px 0 4px' }}>Pedidos recentes</h4>
        <div className="table-wrap"><table className="table" style={{ width: '100%' }}>
          <thead><tr><th>Pedido</th><th>Evento</th><th>Status</th><th>Total</th><th>Pago em</th><th>Campanha</th></tr></thead>
          <tbody>{profile.orders.recent.slice(0, 10).map((order) => (
            <tr key={order.id}><td>{order.orderNumber ?? order.id.slice(0, 8)}</td><td>{order.eventTitle ?? '—'}</td><td><BadgeTone value={order.status} /></td><td>{money(order.totalAmountCents)}</td><td>{dateTime(order.paidAt)}</td><td>{order.campaignCode ?? '—'}</td></tr>
          ))}</tbody>
        </table></div>
      </>}
      {profile.categoryPreferences.length > 0 && <>
        <h4 style={{ margin: '10px 0 4px' }}>Preferências por categoria</h4>
        <ul style={{ paddingLeft: 18, margin: 0 }}>{profile.categoryPreferences.map((pref) => <li key={pref.code}>{pref.name} — <strong>{pref.score}</strong></li>)}</ul>
      </>}
      {profile.originCampaigns.length > 0 && <>
        <h4 style={{ margin: '10px 0 4px' }}>Origens de campanha</h4>
        <ul style={{ paddingLeft: 18, margin: 0 }}>{profile.originCampaigns.map((origin) => <li key={origin.campaignCode}>{origin.campaignCode} — {origin.orders} pedido(s) · {money(origin.revenueCents)}</li>)}</ul>
      </>}
      {profile.favorites.length > 0 && <>
        <h4 style={{ margin: '10px 0 4px' }}>Eventos favoritos</h4>
        <ul style={{ paddingLeft: 18, margin: 0 }}>{profile.favorites.map((favorite) => <li key={favorite.eventId}>{favorite.title ?? favorite.eventId} <span className="muted">· {dateTime(favorite.startsAt)}</span></li>)}</ul>
      </>}
      <div style={{ marginTop: 12 }}>
        <h4 style={{ margin: '0 0 4px' }}>Consentimentos</h4>
        <p className="muted" style={{ margin: 0 }}>
          Newsletter: {profile.consents.newsletter ? (profile.consents.newsletter.consent ? 'consente' : 'não consente') : 'sem registro'}
          {profile.consents.suppression ? ` · Suprimido (${profile.consents.suppression.reason})` : ''}
        </p>
      </div>
      {profile.communication.length > 0 && <>
        <h4 style={{ margin: '10px 0 4px' }}>Comunicação recente</h4>
        <ul style={{ paddingLeft: 18, margin: 0 }}>{profile.communication.slice(0, 5).map((item) => <li key={item.id}><BadgeTone value={item.status} /> <span className="muted">{dateTime(item.sentAt)}</span></li>)}</ul>
      </>}
    </div>
  );
}

export function CrmBuyers({ session }: { session: { permissions: string[] } }) {
  const [items, setItems] = useState<BuyerSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const canExport = session.permissions.includes('crm.exports.read');
  const canList = session.permissions.includes('crm.buyers.read');

  const load = useCallback(async (cursor?: string) => {
    if (cursor) setLoadingMore(true); else setLoading(true);
    setError(null);
    try {
      const result = await crmApi.listBuyers(30, cursor);
      setItems(cursor ? (prev) => [...prev, ...result.items] : result.items);
      setNextCursor(result.nextCursor);
    } catch (reason) { setError(reason); }
    finally { setLoading(false); setLoadingMore(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <Section id="crm-buyers" title="Compradores" subtitle="Base de compradores identificados, com consentimento e origem de campanha" actions={<>
      {canExport && <a className="secondary" href={crmApi.exportBuyersCsvUrl()} target="_blank" rel="noreferrer">Exportar CSV</a>}
      <button className="secondary" type="button" onClick={() => void load()}>Atualizar</button>
    </>}>
      <ErrorBox error={error} />
      {!canList && <Empty what="Sem permissão de leitura de compradores." />}
      {canList && loading && items.length === 0 && <Loading />}
      {!loading && items.length === 0 && <Empty what="Nenhum comprador no escopo." />}
      {items.length > 0 && <div className="table-wrap"><table className="table" style={{ width: '100%' }}>
        <thead><tr><th>Nome</th><th>Email</th><th>Status</th><th>Pedidos</th><th>Gasto</th><th>Último pedido</th><th>Campanhas</th></tr></thead>
        <tbody>{items.map((buyer) => (
          <tr key={buyer.userId} onClick={() => setExpanded(expanded === buyer.userId ? null : buyer.userId)} style={{ cursor: 'pointer' }}>
            <td><strong>{buyer.fullName ?? '—'}</strong></td>
            <td>{buyer.email ?? '—'}</td>
            <td><BadgeTone value={buyer.status} /></td>
            <td>{buyer.paidOrders}<span className="muted"> +{buyer.pendingOrders} pend.</span></td>
            <td>{money(buyer.spentCents)}</td>
            <td>{dateTime(buyer.lastOrderAt)}</td>
            <td>{buyer.campaigns.length ? buyer.campaigns.join(', ') : '—'}</td>
          </tr>
        ))}</tbody>
      </table></div>}
      {expanded && <div className="muted" style={{ marginTop: 6 }}><span className="eyebrow">Perfil de comprador</span></div>}
      {expanded && <BuyerProfileCard buyerId={expanded} />}
      {nextCursor && <button className="secondary" type="button" style={{ marginTop: 8 }} disabled={loadingMore} onClick={() => void load(nextCursor)}>{loadingMore ? 'Carregando…' : 'Carregar mais'}</button>}
    </Section>
  );
}
