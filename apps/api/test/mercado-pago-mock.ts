import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';

export type MockBehavior = 'pending' | 'approved' | 'regressed' | 'amount_mismatch' | 'currency_missing';

interface RemoteRecord {
  id: string;
  order: Record<string, any>;
  behavior: MockBehavior;
}

export interface MercadoPagoMock {
  url: string;
  setBehavior(id: string, behavior: MockBehavior): void;
  readonly createCalls: number;
  readonly getCalls: number;
  readonly searchCalls: number;
  readonly latestOrderId: string | null;
  dropNextCreate(): void;
  malformedNextCreate(): void;
  failNextCreate(): void;
  hideNextSearch(): void;
  close(): Promise<void>;
}

export async function startMercadoPagoMock(): Promise<MercadoPagoMock> {
  // Every instance gets its own prefix so owned rows never collide with another
  // mock instance in the shared test database (provider ids are unique columns).
  const instancePrefix = `mk_${randomUUID().slice(0, 8)}`;
  const byId = new Map<string, RemoteRecord>();
  const byKey = new Map<string, RemoteRecord>();
  let sequence = 0;
  let createCalls = 0;
  let getCalls = 0;
  let searchCalls = 0;
  let dropNextCreate = false;
  let malformedNextCreate = false;
  let failNextCreate = false;
  let hideNextSearch = false;

  const projected = (record: RemoteRecord) => {
    const order = structuredClone(record.order);
    const payment = order.transactions.payments[0];
    if (record.behavior === 'approved') {
      order.status = 'processed'; order.status_detail = 'accredited';
      order.total_paid_amount = order.total_amount;
      payment.status = 'processed'; payment.status_detail = 'accredited';
      payment.paid_amount = payment.amount;
    } else if (record.behavior === 'regressed') {
      order.status = 'action_required'; order.status_detail = 'waiting_transfer';
      order.total_paid_amount = '0.00';
      payment.status = 'pending'; payment.status_detail = 'waiting_transfer';
      payment.paid_amount = '0.00';
    } else if (record.behavior === 'amount_mismatch') {
      order.total_amount = '0.01'; order.total_paid_amount = '0.00';
      payment.paid_amount = '0.00';
    } else if (record.behavior === 'currency_missing') {
      delete order.currency;
      delete order.currency_code;
      delete payment.currency;
      delete payment.currency_code;
    }
    return order;
  };

  const server: Server = createServer(async (request, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.headers.authorization !== 'Bearer test-access-token') {
      send(401, { code: 'MOCK_UNAUTHORIZED', message: 'Invalid mock credential' });
      return;
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    try {
      if (request.method === 'POST' && url.pathname === '/v1/orders') {
        createCalls += 1;
        let text = '';
        for await (const chunk of request) text += chunk;
        const body = JSON.parse(text);
        const key = request.headers['x-idempotency-key'];
        if (typeof key !== 'string' || !key) {
          send(400, { code: 'IDEMPOTENCY_REQUIRED', message: 'Missing idempotency key' });
          return;
        }
        if (failNextCreate) {
          failNextCreate = false;
          send(400, { code: 'MOCK_DEFINITE_FAILURE', message: 'Disposition failure before order creation' });
          return;
        }
        const existing = byKey.get(key);
        if (existing) { send(201, projected(existing)); return; }
        const id = `${instancePrefix}_order_${++sequence}`;
        const paymentId = `${instancePrefix}_payment_${sequence}`;
        const amount = body.transactions.payments[0].amount;
        const record: RemoteRecord = { id, behavior: 'pending', order: {
          id, type: 'online', processing_mode: 'automatic',
          external_reference: body.external_reference,
          total_amount: body.total_amount, total_paid_amount: '0.00',
          status: 'action_required', status_detail: 'waiting_transfer',
          currency: 'BRL', user_id: 'seller-1', live_mode: false,
          transactions: { payments: [{
            id: paymentId, amount, paid_amount: '0.00',
            status: 'pending', status_detail: 'waiting_transfer',
            payment_method: {
              id: 'pix', type: 'bank_transfer',
              qr_code: `00020101021226880014br.gov.bcb.pix.${id}`,
              qr_code_base64: Buffer.from(`qr-${id}`).toString('base64'),
              ticket_url: `https://example.test/pay/${id}`,
            },
          }], refunds: [], chargebacks: [] },
        } };
        byId.set(id, record); byKey.set(key, record);
        if (dropNextCreate) {
          dropNextCreate = false;
          request.socket.destroy();
          return;
        }
        if (malformedNextCreate) {
          malformedNextCreate = false;
          response.writeHead(201, { 'content-type': 'application/json' });
          response.end('{"id":');
          return;
        }
        send(201, projected(record));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/v1/orders') {
        searchCalls += 1;
        if (hideNextSearch) {
          hideNextSearch = false;
          send(200, { data: [], paging: { total: 0, page: 1, page_size: 100 } });
          return;
        }
        const reference = url.searchParams.get('external_reference');
        const data = [...byId.values()]
          .filter((record) => !reference || record.order.external_reference === reference)
          .map(projected);
        send(200, { data, paging: { total: data.length, page: 1, page_size: 100 } });
        return;
      }
      const match = /^\/v1\/orders\/([A-Za-z0-9_-]+)$/u.exec(url.pathname);
      if (request.method === 'GET' && match) {
        getCalls += 1;
        const record = byId.get(match[1]!);
        if (!record) { send(404, { code: 'NOT_FOUND', message: 'Mock order not found' }); return; }
        send(200, projected(record));
        return;
      }
      send(404, { code: 'MOCK_ROUTE_NOT_FOUND', message: 'Unsupported mock route' });
    } catch {
      send(400, { code: 'MOCK_BAD_REQUEST', message: 'Invalid mock request' });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Mock server did not bind a TCP port');
  return {
    url: `http://127.0.0.1:${address.port}`,
    setBehavior(id, behavior) {
      const record = byId.get(id);
      if (!record) throw new Error(`Unknown mock order ${id}`);
      record.behavior = behavior;
    },
    get createCalls() { return createCalls; },
    get getCalls() { return getCalls; },
    get searchCalls() { return searchCalls; },
    get latestOrderId() { return sequence > 0 ? `${instancePrefix}_order_${sequence}` : null; },
    dropNextCreate() { dropNextCreate = true; },
    malformedNextCreate() { malformedNextCreate = true; },
    failNextCreate() { failNextCreate = true; },
    hideNextSearch() { hideNextSearch = true; },
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}
