/**
 * Break-it coverage for Sadad lookup / reconcile safety.
 * Fake fetch + local tmp SQLite only — no live Turso, no real secrets.
 */
import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { menuSchema } from '../src/cms/schema';
import { checkoutSchema } from '../src/ordering/checkout/validation';
import { quoteOrder } from '../src/ordering/checkout/quote';
import { defaultSelection, unitPrice } from '../src/ordering/price';
import type { HostedPaymentGateway } from '../src/ordering/payment-gateway/port';
import type { VerifiedPaymentFact } from '../src/ordering/payment-gateway/types';
import type { SadadConfig } from '../src/ordering/vendors/sadad/config';
import { majorToMinor } from '../src/ordering/vendors/sadad/map-status';
import { SadadApiError, clearSadadTokenCache, listSadadTransactionsByOrderId, loginSadadApi } from '../src/ordering/vendors/sadad/api-client';
import { lookupSadadByOrderId } from '../src/ordering/vendors/sadad/lookup';
import { callbackReturnKind } from '../src/ordering/payment-return';
import {
  SADAD_PAYMENT_EXPIRY_MS,
  SADAD_RECONCILE_MIN_AGE_MS,
} from '../src/ordering/payment-windows';
import { prepareTestSadadDb } from './helpers/test-db';

const secret = 'lookup-safety-fake-secret';
const sadadConfig: SadadConfig = {
  secretKey: secret,
  merchantId: '7015085',
  publicOrigin: 'https://example.test',
  website: 'example.test',
  callbackUrl: 'https://example.test/api/payments/callback',
  mode: 'test',
};

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fakeFetchSequence(handlers: Array<(url: string, init?: RequestInit) => Promise<Response> | Response>) {
  let i = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const handler = handlers[i];
    if (!handler) throw new Error(`unexpected fetch #${i + 1}: ${url}`);
    i += 1;
    return handler(url, init);
  };
  return { fetchImpl, calls: () => i };
}

describe('majorToMinor strict parse', () => {
  test('rejects scientific notation, negatives, NaN, empty, and excess decimals', () => {
    assert.equal(majorToMinor('1e3'), null);
    assert.equal(majorToMinor('-1'), null);
    assert.equal(majorToMinor(-5), null);
    assert.equal(majorToMinor(''), null);
    assert.equal(majorToMinor('   '), null);
    assert.equal(majorToMinor('12.345'), null);
    assert.equal(majorToMinor('NaN'), null);
    assert.equal(majorToMinor(Number.NaN), null);
  });

  test('accepts plain major amounts with up to two decimals', () => {
    assert.equal(majorToMinor('12.34'), 1234);
    assert.equal(majorToMinor('10'), 1000);
    assert.equal(majorToMinor(10.5), 1050);
  });
});

describe('listSadadTransactionsByOrderId shape validation', () => {
  const options = { config: sadadConfig, retries: 0, timeoutMs: 2_000 };

  test('unknown body, 200 error/message, and non-array throw parse — never return []', async () => {
    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, { unexpected: true }),
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, { error: 'nope' }),
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, { message: 'fail' }),
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, { transactions: 'not-an-array' }),
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, null),
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
  });

  test('recognised empty list returns []', async () => {
    assert.deepEqual(
      await listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, []),
      }),
      [],
    );
    assert.deepEqual(
      await listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, { transactions: [] }),
      }),
      [],
    );
  });
});

describe('lookupSadadByOrderId golden cases with fake fetch', () => {
  beforeEach(() => {
    clearSadadTokenCache();
  });

  function loginThen(listBody: unknown) {
    return fakeFetchSequence([
      async () => jsonResponse(200, { accessToken: 'tok-1' }),
      async () => jsonResponse(200, listBody),
    ]);
  }

  test('empty list is not-found processing, never failed', async () => {
    const { fetchImpl } = loginThen([]);
    const fact = await lookupSadadByOrderId('SU-empty', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.ourStatus, 'processing');
    assert.notEqual(fact.ourStatus, 'failed');
    assert.equal(fact.outcome, 'failed');
  });

  test('foreign website_ref_no row is ignored → processing', async () => {
    const { fetchImpl } = loginThen([{
      website_ref_no: 'SU-OTHER',
      transactionStatus: 3,
      txnAmount: '10.00',
      currency: 'QAR',
      transactionNumber: 'SD-foreign',
    }]);
    const fact = await lookupSadadByOrderId('SU-wanted', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.ourStatus, 'processing');
    assert.notEqual(fact.outcome, 'paid');
  });

  test('USD currency on matching row → processing, never failed', async () => {
    const { fetchImpl } = loginThen([{
      website_ref_no: 'SU-usd',
      transactionStatus: 2,
      txnAmount: '10.00',
      currency: 'USD',
      transactionNumber: 'SD-usd',
    }]);
    const fact = await lookupSadadByOrderId('SU-usd', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.ourStatus, 'processing');
    assert.notEqual(fact.ourStatus, 'failed');
  });

  test('text status Paid → processing, never failed', async () => {
    const { fetchImpl } = loginThen([{
      website_ref_no: 'SU-text',
      transactionStatus: 'Paid',
      txnAmount: '10.00',
      currency: 'QAR',
      transactionNumber: 'SD-text',
    }]);
    const fact = await lookupSadadByOrderId('SU-text', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.ourStatus, 'processing');
    assert.notEqual(fact.ourStatus, 'failed');
  });

  test('amount 1e3 on matching row → processing, never failed', async () => {
    const { fetchImpl } = loginThen([{
      website_ref_no: 'SU-sci',
      transactionStatus: 2,
      txnAmount: '1e3',
      currency: 'QAR',
      transactionNumber: 'SD-sci',
    }]);
    const fact = await lookupSadadByOrderId('SU-sci', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.ourStatus, 'processing');
    assert.notEqual(fact.ourStatus, 'failed');
  });

  test('unknown envelope throws parse and does not invent failed', async () => {
    const { fetchImpl } = loginThen({ weird: true });
    await assert.rejects(
      () => lookupSadadByOrderId('SU-env', sadadConfig, { fetchImpl, retries: 0 }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
  });

  test('200 {error} throws parse', async () => {
    const { fetchImpl } = loginThen({ error: 'gateway down' });
    await assert.rejects(
      () => lookupSadadByOrderId('SU-err', sadadConfig, { fetchImpl, retries: 0 }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
  });

  test('500 and timeout surface as SadadApiError kinds', async () => {
    clearSadadTokenCache();
    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        config: sadadConfig,
        retries: 0,
        timeoutMs: 2_000,
        fetchImpl: async () => jsonResponse(500, { message: 'no' }),
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'http',
    );

    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        config: sadadConfig,
        retries: 0,
        timeoutMs: 20,
        fetchImpl: async (_url, init) => {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => resolve(), 200);
            init?.signal?.addEventListener('abort', () => {
              clearTimeout(timer);
              reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            });
          });
          return jsonResponse(200, []);
        },
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'timeout',
    );
  });

  test('token cache reuses login across lookups; refreshes once on 401', async () => {
    let logins = 0;
    let lists = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/login')) {
        logins += 1;
        return jsonResponse(200, { accessToken: `tok-${logins}` });
      }
      lists += 1;
      const auth = String((init?.headers as Record<string, string>)?.Authorization
        ?? (init?.headers as Headers | undefined)?.get?.('Authorization')
        ?? '');
      if (lists === 1) {
        assert.equal(auth, 'tok-1');
        return jsonResponse(401, { message: 'expired' });
      }
      assert.equal(auth, 'tok-2');
      return jsonResponse(200, [{
        website_ref_no: 'SU-cache',
        transactionStatus: 3,
        txnAmount: '5.00',
        currency: 'QAR',
        transactionNumber: 'SD-cache',
      }]);
    };
    const first = await lookupSadadByOrderId('SU-cache', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(first.outcome, 'paid');
    assert.equal(logins, 2);
    const before = logins;
    const second = await lookupSadadByOrderId('SU-cache', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(second.outcome, 'paid');
    assert.equal(logins, before);
  });

  test('matching paid QAR row settles as paid', async () => {
    const { fetchImpl } = loginThen([{
      website_ref_no: 'SU-paid',
      transactionStatus: 3,
      txnAmount: '7.50',
      currency: 'QAR',
      transactionNumber: 'SD-paid',
    }]);
    const fact = await lookupSadadByOrderId('SU-paid', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.outcome, 'paid');
    assert.equal(fact.ourStatus, 'paid');
    assert.equal(fact.amountMinor, 750);
  });

  test('matching row with explicit failure code maps to failed', async () => {
    const { fetchImpl } = loginThen([{
      website_ref_no: 'SU-fail',
      transactionStatus: 2,
      txnAmount: '7.50',
      currency: 'QAR',
      transactionNumber: 'SD-fail',
    }]);
    const fact = await lookupSadadByOrderId('SU-fail', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.ourStatus, 'failed');
    assert.equal(fact.outcome, 'failed');
  });
});

describe('payment-return and voided paid attention', () => {
  test('paid fact with AMOUNT_MISMATCH returns received, not failed', () => {
    assert.equal(callbackReturnKind('paid', { applied: false, reason: 'AMOUNT_MISMATCH' }), 'received');
  });
});

describe('reconcile safety: report mode, closed_at, starvation, unknown body', { concurrency: false }, () => {
  let dir: string;
  let repository: typeof import('../src/ordering/checkout/repository');
  let payments: typeof import('../src/ordering/payments');
  let reconcile: typeof import('../src/ordering/reconcile-sadad');
  let db: (typeof import('../src/cms/db'))['db'];
  const menu = menuSchema.parse(JSON.parse(readFileSync('data/initial-menu.json', 'utf8')));
  const when = new Date('2026-12-07T12:00:00+03:00');
  const dish = menu.dishes.find((item) => item.channels.pickup.visible && item.channels.pickup.available && item.kind.type === 'simple')!;
  const input = checkoutSchema.parse({
    branchId: 'down-town',
    customer: {
      name: 'Safety guest',
      phone: '97455559876',
      brand: 'toyota',
      plate: 'Q654321',
      colour: 'black',
      car: 'test car',
      instructions: '',
    },
    lines: [{
      dishId: dish.id,
      selection: defaultSelection(dish),
      quantity: 1,
      note: '',
      expectedUnitMinor: Math.round(unitPrice(dish, defaultSelection(dish)) * 100),
    }],
  });

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sn-sadad-safety-'));
    process.env.CMS_DATABASE_URL = `file:${dir}/orders.db`;
    process.env.CMS_DATABASE_AUTH_TOKEN = '';
    process.env.VERCEL = '';
    process.env.VERCEL_ENV = 'preview';
    process.env.PAYMENT_PROVIDER = 'sadad';
    process.env.CRON_SECRET = randomUUID();
    process.env.SADAD_SECRET_KEY = secret;
    process.env.SADAD_MERCHANT_ID = '7015085';
    process.env.SADAD_PUBLIC_ORIGIN = 'https://example.test';
    process.env.SADAD_MODE = 'test';
    delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
    delete process.env.RECONCILE_MODE;
    await prepareTestSadadDb(process.env.CMS_DATABASE_URL, secret);
    repository = await import('../src/ordering/checkout/repository');
    payments = await import('../src/ordering/payments');
    reconcile = await import('../src/ordering/reconcile-sadad');
    ({ db } = await import('../src/cms/db'));
    await repository.initOrders();
  });
  after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  async function placeSadad() {
    const snap = await quoteOrder(input, menu, when);
    return repository.persistPendingOrder(
      randomUUID(),
      randomUUID(),
      repository.checkoutRequestHash(input, 'sadad'),
      snap,
      1,
      'sadad',
    );
  }

  async function ageOrder(orderId: string, ageMs: number) {
    const created = new Date(when.getTime() - ageMs).toISOString();
    await db.execute({ sql: 'UPDATE orders SET created_at=? WHERE id=?', args: [created, orderId] });
  }

  function fakeGateway(lookup: (orderId: string) => Promise<VerifiedPaymentFact>): HostedPaymentGateway {
    return {
      name: 'sadad',
      webhookAck: { status: 'success' },
      begin: async () => ({ action: 'https://sadadqa.com/webpurchase', method: 'POST', fields: {} }),
      verifyCallback: async () => { throw new Error('unused'); },
      verifyWebhook: async () => { throw new Error('unused'); },
      lookupByOrderId: lookup,
    };
  }

  test('default RECONCILE_MODE=report logs intent and changes nothing', async () => {
    const order = await placeSadad();
    await ageOrder(order.id, SADAD_PAYMENT_EXPIRY_MS + 60_000);
    const gw = fakeGateway(async (id) => ({
      orderId: id,
      provider: 'sadad',
      reference: `sadad-lookup:${id}`,
      amountMinor: order.totalMinor,
      outcome: 'failed',
      eventKind: 'lookup',
      ourStatus: 'failed',
    }));
    const result = await reconcile.runSadadReconcile({ gateway: gw, now: when, batchSize: 50 });
    assert.equal(result.cancelled, 0);
    assert.equal(result.settled, 0);
    assert.ok((result.reported ?? 0) >= 1 || result.results.some((r) => r.action === 'reported'));
    const row = (await db.execute({ sql: 'SELECT status, closed_at FROM orders WHERE id=?', args: [order.id] })).rows[0];
    assert.equal(String(row.status), 'placed');
    assert.equal(row.closed_at, null);
  });

  test('apply cancel sets closed_at; unknown body never cancels a paid-looking customer', async () => {
    const order = await placeSadad();
    await ageOrder(order.id, SADAD_PAYMENT_EXPIRY_MS + 60_000);
    const gw = fakeGateway(async () => {
      throw new SadadApiError('SADAD_LOOKUP_PARSE', 'parse');
    });
    const result = await reconcile.runSadadReconcile({
      gateway: gw,
      now: when,
      batchSize: 50,
      mode: 'apply',
    });
    assert.equal(result.cancelled, 0);
    const row = (await db.execute({ sql: 'SELECT status FROM orders WHERE id=?', args: [order.id] })).rows[0];
    assert.equal(String(row.status), 'placed');

    const confirmFail = fakeGateway(async (id) => ({
      orderId: id,
      provider: 'sadad',
      reference: `SD-fail-${id}`,
      amountMinor: order.totalMinor,
      outcome: 'failed',
      eventKind: 'lookup',
      ourStatus: 'failed',
    }));
    const cancelled = await reconcile.runSadadReconcile({
      gateway: confirmFail,
      now: when,
      batchSize: 50,
      mode: 'apply',
    });
    assert.ok(cancelled.cancelled >= 1);
    const after = (await db.execute({
      sql: 'SELECT status, closed_at FROM orders WHERE id=?',
      args: [order.id],
    })).rows[0];
    assert.equal(String(after.status), 'cancelled');
    assert.ok(after.closed_at);
  });

  test('empty-list processing fact never cancels even past expiry', async () => {
    const order = await placeSadad();
    await ageOrder(order.id, SADAD_PAYMENT_EXPIRY_MS + 120_000);
    const gw = fakeGateway(async (id) => ({
      orderId: id,
      provider: 'sadad',
      reference: `sadad-lookup:${id}`,
      amountMinor: 0,
      outcome: 'failed',
      eventKind: 'lookup',
      ourStatus: 'processing',
    }));
    const result = await reconcile.runSadadReconcile({
      gateway: gw,
      now: when,
      batchSize: 50,
      mode: 'apply',
    });
    assert.equal(result.cancelled, 0);
    assert.equal(String((await db.execute({ sql: 'SELECT status FROM orders WHERE id=?', args: [order.id] })).rows[0].status), 'placed');
  });

  test('starvation: 25 erroring older + 1 paid newer settles within 2 apply runs', async () => {
    const older: string[] = [];
    for (let i = 0; i < 25; i += 1) {
      const order = await placeSadad();
      await ageOrder(order.id, SADAD_RECONCILE_MIN_AGE_MS + 120_000 + i * 1_000);
      older.push(order.id);
    }
    const newer = await placeSadad();
    await ageOrder(newer.id, SADAD_RECONCILE_MIN_AGE_MS + 60_000);

    const gw = fakeGateway(async (id) => {
      if (older.includes(id)) throw new Error('SADAD_LOOKUP_TIMEOUT');
      return {
        orderId: id,
        provider: 'sadad',
        reference: `SD-new-${id}`,
        amountMinor: newer.totalMinor,
        outcome: 'paid',
        eventKind: 'lookup',
        ourStatus: 'paid',
      };
    });

    await reconcile.runSadadReconcile({ gateway: gw, now: when, batchSize: 25, mode: 'apply' });
    const mid = (await db.execute({ sql: 'SELECT status, paid_at FROM orders WHERE id=?', args: [newer.id] })).rows[0];
    if (String(mid.status) !== 'paid') {
      await reconcile.runSadadReconcile({ gateway: gw, now: when, batchSize: 25, mode: 'apply' });
    }
    const row = (await db.execute({ sql: 'SELECT status, paid_at FROM orders WHERE id=?', args: [newer.id] })).rows[0];
    assert.equal(String(row.status), 'paid');
    assert.ok(row.paid_at);
  });

  test('orders older than max age are ignored unless forced', async () => {
    const order = await placeSadad();
    await ageOrder(order.id, 49 * 60 * 60_000);
    const gw = fakeGateway(async (id) => ({
      orderId: id,
      provider: 'sadad',
      reference: `SD-${id}`,
      amountMinor: order.totalMinor,
      outcome: 'failed',
      eventKind: 'lookup',
      ourStatus: 'failed',
    }));
    const skipped = await reconcile.runSadadReconcile({
      gateway: gw,
      now: when,
      batchSize: 50,
      mode: 'apply',
    });
    assert.equal(skipped.cancelled, 0);
    assert.equal(String((await db.execute({ sql: 'SELECT status FROM orders WHERE id=?', args: [order.id] })).rows[0].status), 'placed');

    const forced = await reconcile.runSadadReconcile({
      gateway: gw,
      now: when,
      batchSize: 50,
      mode: 'apply',
      forceMaxAge: true,
    });
    assert.ok(forced.cancelled >= 1);
  });

  test('paid fact on voided placed order flags voided_paid with audit and ledger', async () => {
    const order = await placeSadad();
    const at = when.toISOString();
    await db.execute({
      sql: 'UPDATE orders SET voided_at=?, void_reason=?, closed_at=? WHERE id=?',
      args: [at, 'test_void', at, order.id],
    });
    const result = await payments.applyVerifiedFact({
      orderId: order.id,
      provider: 'sadad',
      reference: `SD-void-${order.id}`,
      amountMinor: order.totalMinor,
      outcome: 'paid',
      eventKind: 'webhook',
      ourStatus: 'paid',
    }, when);
    assert.equal('latePaid' in result && result.latePaid, true);
    const row = (await db.execute({
      sql: 'SELECT payment_attention, paid_at, status FROM orders WHERE id=?',
      args: [order.id],
    })).rows[0];
    assert.equal(String(row.payment_attention), 'voided_paid');
    assert.equal(row.paid_at, null);
    assert.equal(String(row.status), 'placed');
    const events = (await db.execute({
      sql: "SELECT COUNT(*) AS n FROM payment_events WHERE order_id=? AND kind IN ('late_paid','voided_paid')",
      args: [order.id],
    })).rows[0];
    assert.ok(Number(events.n) >= 1);
    const audit = (await db.execute({
      sql: "SELECT COUNT(*) AS n FROM audit WHERE entity_id=? AND action LIKE 'payment.%'",
      args: [order.id],
    })).rows[0];
    assert.ok(Number(audit.n) >= 1);
  });

  test('auth failure stops the batch with a single error', async () => {
    const a = await placeSadad();
    const b = await placeSadad();
    await ageOrder(a.id, SADAD_RECONCILE_MIN_AGE_MS + 60_000);
    await ageOrder(b.id, SADAD_RECONCILE_MIN_AGE_MS + 90_000);
    let calls = 0;
    const gw = fakeGateway(async () => {
      calls += 1;
      throw new SadadApiError('SADAD_LOOKUP_AUTH', 'auth');
    });
    const result = await reconcile.runSadadReconcile({
      gateway: gw,
      now: when,
      batchSize: 50,
      mode: 'apply',
    });
    assert.equal(result.errors, 1);
    assert.ok(calls <= 1);
    assert.equal(result.processed, 1);
  });
});

describe('loginSadadApi export still works for tests', () => {
  test('login returns access token from body', async () => {
    clearSadadTokenCache();
    const token = await loginSadadApi({
      config: sadadConfig,
      retries: 0,
      fetchImpl: async () => jsonResponse(200, { accessToken: 'abc' }),
    });
    assert.equal(token, 'abc');
  });
});
