import { describe, test, before, after } from 'node:test';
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
import { sadadSignature } from '../src/ordering/vendors/sadad/signature';
import { verifySadadWebhook } from '../src/ordering/vendors/sadad/verify-webhook';
import type { SadadConfig } from '../src/ordering/vendors/sadad/config';
import { callbackReturnKind } from '../src/ordering/payment-return';
import {
  SADAD_PAYMENT_EXPIRY_MS,
  SADAD_RECONCILE_MIN_AGE_MS,
} from '../src/ordering/payment-windows';
import { prepareTestSadadDb } from './helpers/test-db';

const secret = 'reconcile-test-secret';
const sadadConfig: SadadConfig = {
  secretKey: secret,
  merchantId: '7015085',
  publicOrigin: 'https://example.test',
  website: 'example.test',
  callbackUrl: 'https://example.test/api/payments/callback',
  mode: 'test',
};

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

describe('sadad reconcile and late payment', { concurrency: false }, () => {
  let dir: string;
  let repository: typeof import('../src/ordering/checkout/repository');
  let coupons: typeof import('../src/ordering/coupons/repository');
  let payments: typeof import('../src/ordering/payments');
  let reconcile: typeof import('../src/ordering/reconcile-sadad');
  let db: (typeof import('../src/cms/db'))['db'];
  const menu = menuSchema.parse(JSON.parse(readFileSync('data/initial-menu.json', 'utf8')));
  const when = new Date('2026-12-07T12:00:00+03:00');
  const dish = menu.dishes.find((item) => item.channels.pickup.visible && item.channels.pickup.available && item.kind.type === 'simple')!;
  const input = checkoutSchema.parse({
    branchId: 'down-town',
    customer: {
      name: 'Reconcile guest',
      phone: '97455551234',
      brand: 'toyota',
      plate: 'Q123456',
      colour: 'silver',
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
    dir = mkdtempSync(join(tmpdir(), 'sn-sadad-reconcile-'));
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
    await prepareTestSadadDb(process.env.CMS_DATABASE_URL, secret);
    repository = await import('../src/ordering/checkout/repository');
    coupons = await import('../src/ordering/coupons/repository');
    payments = await import('../src/ordering/payments');
    reconcile = await import('../src/ordering/reconcile-sadad');
    ({ db } = await import('../src/cms/db'));
    await repository.initOrders();
  });
  after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  async function placeSadad(code?: string) {
    const body = code ? checkoutSchema.parse({ ...input, couponCode: code }) : input;
    const snap = await quoteOrder(body, menu, when);
    const session = randomUUID();
    const order = await repository.persistPendingOrder(
      session,
      randomUUID(),
      repository.checkoutRequestHash(body, 'sadad'),
      snap,
      1,
      'sadad',
    );
    return { order, session, snap };
  }

  async function ageOrder(orderId: string, ageMs: number, now = when) {
    const created = new Date(now.getTime() - ageMs).toISOString();
    await db.execute({ sql: 'UPDATE orders SET created_at=? WHERE id=?', args: [created, orderId] });
  }

  test('missed webhook: paid at Sadad, reconciler settles once with outbox and coupon', async () => {
    await coupons.createCoupon({ code: 'RECON1', kind: 'amount', value: 100, expiresAt: '2099-01-01T00:00:00.000Z' }, when);
    const { order } = await placeSadad('RECON1');
    await ageOrder(order.id, SADAD_RECONCILE_MIN_AGE_MS + 60_000);
    const reference = `SD-recon-${order.id}`;
    const gw = fakeGateway(async (id) => ({
      orderId: id,
      provider: 'sadad',
      reference,
      amountMinor: order.totalMinor,
      outcome: 'paid',
      eventKind: 'lookup',
      ourStatus: 'paid',
    }));
    const first = await reconcile.runSadadReconcile({ gateway: gw, now: when, batchSize: 50, mode: 'apply' });
    assert.equal(first.settled, 1);
    const row = (await db.execute({ sql: 'SELECT status, paid_at FROM orders WHERE id=?', args: [order.id] })).rows[0];
    assert.equal(String(row.status), 'paid');
    assert.ok(row.paid_at);
    const outbox = (await db.execute({
      sql: "SELECT COUNT(*) AS n FROM order_outbox WHERE order_id=? AND event='order.paid'",
      args: [order.id],
    })).rows[0];
    assert.equal(Number(outbox.n), 1);
    const attempt = (await db.execute({
      sql: 'SELECT status FROM payment_attempts WHERE order_id=?',
      args: [order.id],
    })).rows[0];
    assert.equal(String(attempt.status), 'paid');
    const coupon = (await db.execute({
      sql: 'SELECT status, redeemed_order_id FROM coupons WHERE code=?',
      args: ['RECON1'],
    })).rows[0];
    assert.equal(String(coupon.status), 'redeemed');
    assert.equal(String(coupon.redeemed_order_id), order.id);

    const second = await reconcile.runSadadReconcile({ gateway: gw, now: when, batchSize: 50, mode: 'apply' });
    assert.equal(second.settled, 0);
    const outbox2 = (await db.execute({
      sql: "SELECT COUNT(*) AS n FROM order_outbox WHERE order_id=? AND event='order.paid'",
      args: [order.id],
    })).rows[0];
    assert.equal(Number(outbox2.n), 1);
  });

  test('reconciler run 10 times and 2 concurrent runs: one settle, no duplicate ledger or outbox', async () => {
    const { order } = await placeSadad();
    await ageOrder(order.id, SADAD_RECONCILE_MIN_AGE_MS + 60_000);
    const reference = `SD-idem-${order.id}`;
    const gw = fakeGateway(async (id) => ({
      orderId: id,
      provider: 'sadad',
      reference,
      amountMinor: order.totalMinor,
      outcome: 'paid',
      eventKind: 'lookup',
      ourStatus: 'paid',
    }));
    for (let i = 0; i < 8; i += 1) {
      await reconcile.runSadadReconcile({ gateway: gw, now: when, batchSize: 50, mode: 'apply' });
    }
    await Promise.all([
      reconcile.runSadadReconcile({ gateway: gw, now: when, batchSize: 50, mode: 'apply' }),
      reconcile.runSadadReconcile({ gateway: gw, now: when, batchSize: 50, mode: 'apply' }),
    ]);
    const outbox = (await db.execute({
      sql: "SELECT COUNT(*) AS n FROM order_outbox WHERE order_id=? AND event='order.paid'",
      args: [order.id],
    })).rows[0];
    assert.equal(Number(outbox.n), 1);
    const settledEvents = (await db.execute({
      sql: "SELECT COUNT(*) AS n FROM payment_events WHERE order_id=? AND kind='settled'",
      args: [order.id],
    })).rows[0];
    assert.equal(Number(settledEvents.n), 1);
  });

  test('abandoned order: Sadad not paid at 31 minutes cancels; 29 minutes untouched', async () => {
    await coupons.createCoupon({ code: 'ABANDON1', kind: 'amount', value: 50, expiresAt: '2099-01-01T00:00:00.000Z' }, when);
    const old = await placeSadad('ABANDON1');
    await ageOrder(old.order.id, SADAD_PAYMENT_EXPIRY_MS + 60_000);
    const young = await placeSadad();
    await ageOrder(young.order.id, SADAD_PAYMENT_EXPIRY_MS - 60_000);

    const gw = fakeGateway(async (id) => ({
      orderId: id,
      provider: 'sadad',
      reference: `sadad-lookup:${id}`,
      amountMinor: 0,
      outcome: 'failed',
      eventKind: 'lookup',
      ourStatus: 'failed',
    }));
    const result = await reconcile.runSadadReconcile({ gateway: gw, now: when, batchSize: 50, mode: 'apply' });
    assert.ok(result.cancelled >= 1);
    const cancelled = (await db.execute({ sql: 'SELECT status, purge_after FROM orders WHERE id=?', args: [old.order.id] })).rows[0];
    assert.equal(String(cancelled.status), 'cancelled');
    assert.ok(cancelled.purge_after);
    const attempt = (await db.execute({
      sql: 'SELECT status FROM payment_attempts WHERE order_id=?',
      args: [old.order.id],
    })).rows[0];
    assert.equal(String(attempt.status), 'cancelled');
    const coupon = (await db.execute({
      sql: 'SELECT status, held_order_id FROM coupons WHERE code=?',
      args: ['ABANDON1'],
    })).rows[0];
    assert.equal(String(coupon.status), 'available');
    assert.equal(coupon.held_order_id, null);

    const youngRow = (await db.execute({ sql: 'SELECT status FROM orders WHERE id=?', args: [young.order.id] })).rows[0];
    assert.equal(String(youngRow.status), 'placed');
  });

  test('lookup timeout/error leaves order placed and never cancels', async () => {
    const { order } = await placeSadad();
    await ageOrder(order.id, SADAD_PAYMENT_EXPIRY_MS + 120_000);
    const gw = fakeGateway(async () => {
      throw new Error('SADAD_LOOKUP_TIMEOUT');
    });
    const result = await reconcile.runSadadReconcile({ gateway: gw, now: when, batchSize: 50, mode: 'apply' });
    assert.ok(result.errors >= 1);
    const row = (await db.execute({ sql: 'SELECT status FROM orders WHERE id=?', args: [order.id] })).rows[0];
    assert.equal(String(row.status), 'placed');
  });

  test('payment after expiry records late_paid and does not tell customer it failed', async () => {
    const { order } = await placeSadad();
    await ageOrder(order.id, SADAD_PAYMENT_EXPIRY_MS + 60_000);
    const notPaid = fakeGateway(async (id) => ({
      orderId: id,
      provider: 'sadad',
      reference: `sadad-lookup:${id}`,
      amountMinor: 0,
      outcome: 'failed',
      eventKind: 'lookup',
      ourStatus: 'failed',
    }));
    await reconcile.runSadadReconcile({ gateway: notPaid, now: when, batchSize: 50, mode: 'apply' });
    const cancelled = (await db.execute({ sql: 'SELECT status FROM orders WHERE id=?', args: [order.id] })).rows[0];
    assert.equal(String(cancelled.status), 'cancelled');

    const lateFact: VerifiedPaymentFact = {
      orderId: order.id,
      provider: 'sadad',
      reference: `SD-late-${order.id}`,
      amountMinor: order.totalMinor,
      outcome: 'paid',
      eventKind: 'webhook',
      ourStatus: 'paid',
    };
    const webhookResult = await payments.applyVerifiedFact(lateFact, when);
    assert.equal('latePaid' in webhookResult && webhookResult.latePaid, true);
    assert.equal(callbackReturnKind('paid', webhookResult), 'received');

    const attention = (await db.execute({
      sql: 'SELECT payment_attention, paid_at, status FROM orders WHERE id=?',
      args: [order.id],
    })).rows[0];
    assert.equal(String(attention.payment_attention), 'late_paid');
    assert.equal(attention.paid_at, null);
    assert.equal(String(attention.status), 'cancelled');
    const lateEvents = (await db.execute({
      sql: "SELECT COUNT(*) AS n FROM payment_events WHERE order_id=? AND kind='late_paid'",
      args: [order.id],
    })).rows[0];
    assert.equal(Number(lateEvents.n), 1);

    const callbackFact: VerifiedPaymentFact = { ...lateFact, eventKind: 'callback', reference: `SD-late-cb-${order.id}` };
    const callbackResult = await payments.applyVerifiedFact(callbackFact, when);
    assert.equal('latePaid' in callbackResult && callbackResult.latePaid, true);
    const settled = (await db.execute({
      sql: "SELECT COUNT(*) AS n FROM payment_events WHERE order_id=? AND kind='settled'",
      args: [order.id],
    })).rows[0];
    assert.equal(Number(settled.n), 0);
  });

  test('amount mismatch from lookup is not settled and is flagged', async () => {
    const { order } = await placeSadad();
    await ageOrder(order.id, SADAD_RECONCILE_MIN_AGE_MS + 60_000);
    const gw = fakeGateway(async (id) => ({
      orderId: id,
      provider: 'sadad',
      reference: `SD-mismatch-${id}`,
      amountMinor: order.totalMinor + 100,
      outcome: 'paid',
      eventKind: 'lookup',
      ourStatus: 'paid',
    }));
    const result = await reconcile.runSadadReconcile({ gateway: gw, now: when, batchSize: 50, mode: 'apply' });
    assert.equal(result.settled, 0);
    const row = (await db.execute({
      sql: 'SELECT status, paid_at, payment_attention FROM orders WHERE id=?',
      args: [order.id],
    })).rows[0];
    assert.equal(String(row.status), 'placed');
    assert.equal(row.paid_at, null);
    assert.equal(String(row.payment_attention), 'amount_mismatch');
  });

  test('out-of-order webhook paid then callback failed ends paid; failed then paid ends paid', async () => {
    const a = await placeSadad();
    const paid: VerifiedPaymentFact = {
      orderId: a.order.id,
      provider: 'sadad',
      reference: `SD-oo-a-${a.order.id}`,
      amountMinor: a.order.totalMinor,
      outcome: 'paid',
      eventKind: 'webhook',
      ourStatus: 'paid',
    };
    await payments.applyVerifiedFact(paid, when);
    await payments.applyVerifiedFact({
      ...paid,
      eventKind: 'callback',
      outcome: 'failed',
      ourStatus: 'failed',
      reference: `SD-oo-a-fail-${a.order.id}`,
    }, when);
    assert.equal(String((await db.execute({ sql: 'SELECT status FROM orders WHERE id=?', args: [a.order.id] })).rows[0].status), 'paid');

    const b = await placeSadad();
    await payments.applyVerifiedFact({
      orderId: b.order.id,
      provider: 'sadad',
      reference: `SD-oo-b-fail-${b.order.id}`,
      amountMinor: b.order.totalMinor,
      outcome: 'failed',
      eventKind: 'callback',
      ourStatus: 'failed',
    }, when);
    await payments.applyVerifiedFact({
      orderId: b.order.id,
      provider: 'sadad',
      reference: `SD-oo-b-${b.order.id}`,
      amountMinor: b.order.totalMinor,
      outcome: 'paid',
      eventKind: 'webhook',
      ourStatus: 'paid',
    }, when);
    assert.equal(String((await db.execute({ sql: 'SELECT status FROM orders WHERE id=?', args: [b.order.id] })).rows[0].status), 'paid');
  });

  test('unsigned webhook rejected; unauthorised cron returns 401', async () => {
    assert.throws(() => verifySadadWebhook({
      websiteRefNo: 'SU-x',
      txnAmount: '5.00',
      transactionStatus: '3',
      checksumhash: 'deadbeef',
    }, sadadConfig));

    const { GET } = await import('../src/app/api/cron/reconcile-sadad/route');
    const unauth = await GET(new Request('http://localhost/api/cron/reconcile-sadad'));
    assert.equal(unauth.status, 401);
  });

  test('status-3 webhook with invoiceNumber accepts when signature covers it', () => {
    const body: Record<string, string> = {
      websiteRefNo: 'SU-invoice-1',
      txnAmount: '12.00',
      transactionStatus: '3',
      transactionNumber: 'SD-inv-1',
      invoiceNumber: 'INV-EXTRA-1',
      isTestMode: '1',
    };
    body.checksumhash = sadadSignature(secret, body);
    const fact = verifySadadWebhook(body, sadadConfig);
    assert.equal(fact.outcome, 'paid');
    assert.equal(fact.orderId, 'SU-invoice-1');
    assert.equal(fact.reference, 'SD-inv-1');
    // Dropping invoiceNumber while keeping the old checksum must fail (field is signed).
    const stale = { ...body };
    delete stale.invoiceNumber;
    assert.throws(() => verifySadadWebhook(stale, sadadConfig));
  });
});
