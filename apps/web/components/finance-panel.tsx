'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { SessionResponse } from '@jp2/contracts';
import { ApiError } from '../lib/api';
import { money } from '../lib/commerce';
import type { EventFinanceReport, OrganizerBalance, PayoutPresentation } from '@jp2/contracts';
import {
  cancelPayout, createPayout, getBalance, getEventFinanceReport, listPayouts,
} from '../lib/finance';

interface OrganizerRef {
  id: string;
  legalName: string;
  tradeName: string | null;
}

interface EventRef {
  id: string;
  title: string;
  organizerId?: string | null;
}

const PAYOUT_STATUS_LABEL: Record<string, string> = {
  REQUESTED: 'Solicitado', APPROVED: 'Aprovado', PROCESSING: 'Processando', PAID: 'Pago',
  REJECTED: 'Rejeitado', CANCELLED: 'Cancelado', FAILED: 'Falhou', REQUIRES_ACTION: 'Requer ação',
};

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return `${error.problem.detail} [${error.problem.code}]`;
  return error instanceof Error ? error.message : 'Erro inesperado';
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('pt-BR');
}

function CardsGrid({ balance }: { balance: OrganizerBalance }) {
  const items: Array<[string, string]> = [
    ['Receita bruta', money(balance.grossCents)],
    ['Reembolsado', money(balance.refundedCents)],
    ['Taxas de plataforma', money(balance.platformFeesCents)],
    ['Taxas de pagamento (PSP)', money(balance.pspFeesCents)],
    ['Receita líquida acumulada', money(balance.netAccruedCents)],
    ['Solicitado em repasse', money(balance.requestedOrProcessingCents)],
    ['Saldo disponível', money(balance.availableCents)],
    ['Pendente (aguardando pagamento)', money(balance.pendingCents)],
    ['Bloqueado (a revisão)', money(balance.blockedCents)],
  ];
  return (
    <dl className="facts">
      {items.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
      <div><dt>Reembolsos concluídos</dt><dd>{balance.refundsCompleted}</dd></div>
      <div><dt>Repasses solicitados</dt><dd>{balance.payoutsRequested}</dd></div>
      <div><dt>Repasses pagos</dt><dd>{balance.payoutsPaid}</dd></div>
    </dl>
  );
}

function ReportView({ report }: { report: EventFinanceReport }) {
  const items: Array<[string, string]> = [
    ['Receita bruta', money(report.grossCents)],
    ['Taxas de plataforma', money(report.platformFeesCents)],
    ['Taxas de pagamento (PSP)', money(report.pspFeesCents)],
    ['Receita líquida acumulada', money(report.netAccruedCents)],
    ['Reembolsado', money(report.refundedCents)],
    ['Pedidos totais', String(report.ordersTotal)],
    ['Pedidos pagos', String(report.ordersPaid)],
    ['Pedidos pendentes', String(report.ordersPending)],
  ];
  return (
    <dl className="facts">
      {items.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

export function FinancePanel({
  session,
  organizers,
  events,
}: {
  session: SessionResponse;
  organizers: OrganizerRef[];
  events: EventRef[];
}) {
  const [balance, setBalance] = useState<OrganizerBalance | null>(null);
  const [report, setReport] = useState<EventFinanceReport | null>(null);
  const [payouts, setPayouts] = useState<PayoutPresentation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedOrganizerId, setSelectedOrganizerId] = useState<string | null>(organizers[0]?.id ?? null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [amountBrl, setAmountBrl] = useState('');
  const [reason, setReason] = useState('');
  const [busyPayoutId, setBusyPayoutId] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());

  const canRead = session.permissions.includes('finance.settlements.read');
  const canRequest = session.permissions.includes('finance.payouts.create');

  const scopedEvents = useMemo(
    () => events.filter((event) => !selectedOrganizerId || !event.organizerId || event.organizerId === selectedOrganizerId),
    [events, selectedOrganizerId],
  );
  const selectedEvent = scopedEvents.find((event) => event.id === selectedEventId) ?? scopedEvents[0] ?? null;

  useEffect(() => {
    setSelectedEventId(scopedEvents[0]?.id ?? null);
  }, [scopedEvents]);

  useEffect(() => {
    if (!selectedOrganizerId) return;
    let active = true;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const [balanceResult, payoutList] = await Promise.all([
          getBalance(selectedOrganizerId),
          listPayouts({ organizerId: selectedOrganizerId, limit: 20 }),
        ]);
        if (!active) return;
        setBalance(balanceResult);
        setPayouts(payoutList.items);
      } catch (reason) {
        if (active) setError(errorMessage(reason));
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [selectedOrganizerId]);

  useEffect(() => {
    let active = true;
    if (!selectedEvent) { setReport(null); return () => { active = false; }; }
    setReport(null);
    getEventFinanceReport(selectedEvent.id)
      .then((result) => { if (active) setReport(result); })
      .catch((reason) => { if (active) setError(errorMessage(reason)); });
    return () => { active = false; };
  }, [selectedEvent]);

  const keyFor = (fingerprint: string) => {
    let key = keys.current.get(fingerprint);
    if (!key) { key = crypto.randomUUID(); keys.current.set(fingerprint, key); }
    return key;
  };

  async function reload() {
    if (!selectedOrganizerId) return;
    const [balanceResult, payoutList] = await Promise.all([
      getBalance(selectedOrganizerId),
      listPayouts({ organizerId: selectedOrganizerId, limit: 20 }),
    ]);
    setBalance(balanceResult);
    setPayouts(payoutList.items);
  }

  async function submitRequest(event: FormEvent) {
    event.preventDefault();
    setError(null); setNotice(null);
    const cents = Math.round(Number(amountBrl.replace(',', '.')) * 100);
    if (!Number.isFinite(cents) || cents < 1) { setError('Informe um valor válido em BRL.'); return; }
    if (!reason.trim()) { setError('Informe o motivo do repasse.'); return; }
    setBusyPayoutId('new');
    try {
      const created = await createPayout({
        amountCents: cents, reason: reason.trim(), organizerId: selectedOrganizerId ?? undefined,
      }, keyFor(`payout-request:${selectedOrganizerId}:${cents}:${reason.trim()}`));
      setNotice(`Repasse ${money(cents)} solicitado (${PAYOUT_STATUS_LABEL[created.status] ?? created.status}).`);
      setAmountBrl(''); setReason('');
      await reload();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusyPayoutId(null); }
  }

  async function cancel(payout: PayoutPresentation) {
    setError(null); setNotice(null); setBusyPayoutId(payout.id);
    try {
      const updated = await cancelPayout(payout.id, keyFor(`payout-cancel:${payout.id}:${payout.version}`));
      setNotice(`Repasse ${money(payout.amountCents)} cancelado (${PAYOUT_STATUS_LABEL[updated.status] ?? updated.status}).`);
      await reload();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusyPayoutId(null); }
  }

  if (!canRead) return null;

  return (
    <>
      <section className="mp-admin-section" aria-labelledby="finance-title">
        <div className="section-heading">
          <h2 id="finance-title">Financeiro — declaração do organizador</h2>
          {organizers.length > 1 && (
            <select aria-label="Organizador" value={selectedOrganizerId ?? ''} onChange={(e) => setSelectedOrganizerId(e.target.value || null)}>
              {organizers.map((item) => <option key={item.id} value={item.id}>{item.tradeName ?? item.legalName}</option>)}
            </select>
          )}
        </div>
        {error && <p className="mp-alert" role="alert">{error}</p>}
        {notice && <p className="mp-notice" role="status">{notice}</p>}
        {loading ? <p className="muted">Carregando saldo…</p>
          : balance
            ? <CardsGrid balance={balance} />
            : <p className="muted">Saldo indisponível para este organizador.</p>}
      </section>

      <section className="mp-admin-section" aria-labelledby="finance-report-title">
        <div className="section-heading">
          <h2 id="finance-report-title">Relatório por evento</h2>
          {scopedEvents.length > 1 && (
            <select aria-label="Evento" value={selectedEvent?.id ?? ''} onChange={(e) => setSelectedEventId(e.target.value || null)}>
              {scopedEvents.map((event) => <option key={event.id} value={event.id}>{event.title}</option>)}
            </select>
          )}
        </div>
        {!selectedEvent ? <p className="muted">Nenhum evento escopado.</p>
          : report ? <ReportView report={report} />
            : <p className="muted">Carregando relatório…</p>}
      </section>

      <section className="mp-admin-section" aria-labelledby="finance-payouts-title">
        <h2 id="finance-payouts-title">Repasses</h2>
        {payouts.length === 0 ? <p className="muted">Nenhum repasse solicitado ainda.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Valor</th><th>Status</th><th>Motivo</th><th>Criado em</th><th></th></tr></thead>
              <tbody>
                {payouts.map((payout) => (
                  <tr key={payout.id}>
                    <td>{money(payout.amountCents)}</td>
                    <td>{PAYOUT_STATUS_LABEL[payout.status] ?? payout.status}</td>
                    <td>{payout.reason}{payout.providerFailureReason ? <small className="notice-failure"> ({payout.providerFailureReason})</small> : null}</td>
                    <td>{formatDate(payout.createdAt)}</td>
                    <td>{canRequest && payout.status === 'REQUESTED'
                      ? <button type="button" className="secondary" disabled={busyPayoutId === payout.id} onClick={() => void cancel(payout)}>Cancelar</button>
                      : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {canRequest && (
          <form onSubmit={submitRequest} className="mp-form-grid">
            <label>Valor (BRL)<input inputMode="decimal" placeholder="0,00" value={amountBrl} onChange={(e) => setAmountBrl(e.target.value)} required /></label>
            <label>Motivo<input value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} /></label>
            <button disabled={busyPayoutId === 'new'} type="submit">Solicitar repasse</button>
          </form>
        )}
      </section>
    </>
  );
}
