'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { CouponView, SessionResponse } from '../lib/commerce';
import {
  createCoupon, listCoupons, money, readableError, setCouponActive,
  type CreateCouponInput,
} from '../lib/commerce';

interface OrganizerOption {
  id: string;
  legalName: string;
  tradeName: string | null;
}

interface CouponsPanelProps {
  session: SessionResponse;
  organizers: OrganizerOption[];
}

const key = () => crypto.randomUUID();

/** Internal coupon management: list, create and activate/deactivate. */
export function CouponsPanel({ session, organizers }: CouponsPanelProps) {
  const [coupons, setCoupons] = useState<CouponView[]>([]);
  const [loading, setLoading] = useState(false);
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [discountType, setDiscountType] = useState<'PERCENTAGE' | 'FIXED_AMOUNT'>('PERCENTAGE');
  const [discountValue, setDiscountValue] = useState('10');
  const [scope, setScope] = useState<'PLATFORM' | 'ORGANIZER'>('PLATFORM');
  const [organizerId, setOrganizerId] = useState('');
  const [maxUses, setMaxUses] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const readable = session.permissions.includes('coupons.read.internal');
  const manageable = session.permissions.some((permission) => permission === 'coupons.manage.platform' || permission === 'coupons.manage.organizer');

  const load = useCallback(async () => {
    if (!readable) return;
    setLoading(true); setError(null);
    try { setCoupons((await listCoupons()).items); }
    catch (reason) { setError(readableError(reason)); }
    finally { setLoading(false); }
  }, [readable]);

  useEffect(() => { void load(); }, [load]);

  async function create(event: FormEvent) {
    event.preventDefault(); setError(null);
    setBusyKey('create');
    try {
      const payload: CreateCouponInput = {
        code: code.trim().toUpperCase(),
        description: description.trim() || undefined,
        discountType,
        discountValue: Math.round(Number(discountValue)),
        organizerId: scope === 'ORGANIZER' ? (organizerId || undefined) : undefined,
        maxUses: maxUses ? Math.floor(Number(maxUses)) : undefined,
        endsAt: endsAt ? new Date(endsAt).toISOString() : undefined,
      };
      await createCoupon(payload, key());
      setCode(''); setDescription(''); setMaxUses(''); setEndsAt('');
      await load();
    } catch (reason) { setError(readableError(reason)); }
    finally { setBusyKey(null); }
  }

  async function toggle(coupon: CouponView) {
    setError(null); setBusyKey(coupon.id);
    try {
      await setCouponActive(coupon.id, !coupon.active, coupon.version, key());
      await load();
    } catch (reason) { setError(readableError(reason)); }
    finally { setBusyKey(null); }
  }

  if (!readable) return null;
  return <section className="mp-admin-section" aria-labelledby="coupons-title">
    <h2 id="coupons-title">Cupons</h2>
    <p className="muted">Gerenciados pela equipe interna. Organizador não publica condições sozinho.</p>
    {error && <p className="mp-alert" role="alert">{error}</p>}
    {manageable && <form onSubmit={create} className="mp-form-grid">
      <label>Código<input required maxLength={64} placeholder="WELCOME10" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /></label>
      <label>Tipo<select value={discountType} onChange={(e) => setDiscountType(e.target.value as 'PERCENTAGE' | 'FIXED_AMOUNT')}>
        <option value="PERCENTAGE">Percentual (%)</option><option value="FIXED_AMOUNT">Valor em R$ (centavos)</option></select></label>
      <label>Valor{discountType === 'PERCENTAGE' ? ' (%)' : ' (centavos)'}<input required type="number" min={1} max={discountType === 'PERCENTAGE' ? 100 : 100_000_000} value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} /></label>
      <label>Escopo<select value={scope} onChange={(e) => setScope(e.target.value as 'PLATFORM' | 'ORGANIZER')}>
        <option value="PLATFORM">Plataforma (todos os eventos)</option><option value="ORGANIZER">Organizador</option></select></label>
      {scope === 'ORGANIZER' && <label>Organizador<select required value={organizerId} onChange={(e) => setOrganizerId(e.target.value)}>
        <option value="">Selecione…</option>
        {organizers.map((item) => <option key={item.id} value={item.id}>{item.tradeName ?? item.legalName}</option>)}
      </select></label>}
      <label>Usos máximos<input type="number" min={1} placeholder="Ilimitado" value={maxUses} onChange={(e) => setMaxUses(e.target.value)} /></label>
      <label>Encerra em<input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} /></label>
      <button type="submit" disabled={busyKey === 'create'}>Criar cupom</button>
    </form>}
    {loading ? <p className="muted">Carregando cupons…</p> : coupons.length ? <div className="table-wrap"><table>
      <thead><tr><th>Código</th><th>Desconto</th><th>Escopo</th><th>Usos</th><th>Estado</th><th /></tr></thead>
      <tbody>{coupons.map((coupon) => <tr key={coupon.id}>
        <td>{coupon.code}<small>{coupon.description ?? ''}</small></td>
        <td>{coupon.discountType === 'PERCENTAGE' ? `${coupon.discountValue}%` : money(coupon.discountValue)}</td>
        <td>{coupon.organizerId ? (organizers.find((item) => item.id === coupon.organizerId)?.tradeName ?? coupon.organizerId) : 'Plataforma'}</td>
        <td>{coupon.currentUses}{coupon.maxUses ? ` / ${coupon.maxUses}` : ''}</td>
        <td>{coupon.active ? 'Ativo' : 'Suspenso'}</td>
        {manageable && <td><button className="secondary" disabled={busyKey === coupon.id} onClick={() => toggle(coupon)}>{coupon.active ? 'Desativar' : 'Ativar'}</button></td>}
      </tr>)}</tbody>
    </table></div> : <p className="muted">Nenhum cupom registrado ou permissão de leitura.</p>}
    <p className="muted">Uso do cupom é decrementado atomicamente na reserva — um cupom nunca pode ser reusado após atingir o limite.</p>
  </section>;
}
