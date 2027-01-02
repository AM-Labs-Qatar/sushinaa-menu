import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareTestDb } from './helpers/test-db';
import { allocateShiftPayments, computeShiftSummary } from '../src/ordering/shift-math';

let db: typeof import('../src/cms/db')['db'];
let report: typeof import('../src/ordering/sales-report');
let dir: string;
const all = { kind: 'all' as const };
const town = { kind: 'branch' as const, branchId: 'down-town' as const };
const id = (n: number) => `SU-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (iso: string) => new Date(iso).toISOString();

const burger = {
  dishId: 'sushinaa-burger', name: 'Burger', nameAr: 'برجر', quantity: 1, unitMinor: 4000, totalMinor: 4000, selection: {}, note: '',
};

async function insertOrder(row: {
  n: number;
  branch?: string;
  status?: string;
  method: string;
  paidAt: string | null;
  createdAt: string;
  total: number;
  surface?: string | null;
  createdBy?: string | null;
  paidBy?: string | null;
  voidedAt?: string | null;
  refundedAt?: string | null;
  coupon?: number;
  lines?: unknown[];
}) {
  const snapshot = {
    lines: row.lines ?? [{ ...burger, unitMinor: row.total, totalMinor: row.total }],
    ...(row.coupon ? { coupon: { code: 'SAVE', discountMinor: row.coupon } } : {}),
  };
  await db.execute({
    sql: `INSERT INTO orders(id,branch_id,status,payment_method,paid_at,session_hash,idempotency_key,request_hash,snapshot,total_minor,currency,customer_name,customer_phone,car_plate,created_at,updated_at,order_number,print_count,order_surface,voided_at,refunded_at,created_by,paid_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    args: [
      id(row.n), row.branch ?? 'down-town', row.status ?? 'completed', row.method, row.paidAt,
      'session', String(row.n), 'request', JSON.stringify(snapshot), row.total, 'QAR', `Guest ${row.n}`,
      '55551234', `Q${row.n}`, row.createdAt, row.refundedAt ?? row.voidedAt ?? row.paidAt ?? row.createdAt,
      101100000 + row.n, 0, row.surface === undefined ? (row.method === 'sadad' || row.method === 'mock' || row.method === 'pay_at_pickup' ? 'pickup' : 'staff') : row.surface,
      row.voidedAt ?? null, row.refundedAt ?? null, row.createdBy ?? null, row.paidBy ?? null,
    ],
  });
}

async function tender(n: number, kind: 'cash' | 'card', amount: number, position = 0) {
  await db.execute({
    sql: 'INSERT INTO order_tenders(id,order_id,kind,amount_minor,created_at,position) VALUES (?,?,?,?,?,?)',
    args: [`t-${n}-${position}-${kind}`, id(n), kind, amount, at('2026-12-10T10:00:00+03:00'), position],
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sn-sales-report-'));
  process.env.CMS_DATABASE_URL = `file:${dir}/menu.db`;
  process.env.VERCEL = '';
  process.env.VERCEL_ENV = '';
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  ({ db } = await import('../src/cms/db'));
  const repo = await import('../src/ordering/checkout/repository');
  await repo.initOrders();
  report = await import('../src/ordering/sales-report');
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('allocateShiftPayments matches computeShiftSummary payment totals', () => {
  const orders = [
    { id: 'o1', orderNumber: 1, paymentMethod: 'cash', totalMinor: 4000, paidAt: '2026-10-23T12:00:00Z', sadadReference: null },
    { id: 'o2', orderNumber: 2, paymentMethod: 'sadad', totalMinor: 9000, paidAt: '2026-10-23T12:15:00Z', sadadReference: 'TXN' },
    { id: 'o3', orderNumber: 3, paymentMethod: 'sadad_app', totalMinor: 3500, paidAt: '2026-10-23T12:20:00Z', sadadReference: null },
  ];
  const tenders = [{ orderId: 'o1', kind: 'cash' as const, amountMinor: 4000 }];
  const allocated = allocateShiftPayments(orders, tenders);
  const summary = computeShiftSummary({ openingFloatMinor: 0, countedCashMinor: 0, orders, tenders });
  assert.equal(allocated.cashMinor, summary.cashMinor);
  assert.equal(allocated.sadadMinor, summary.sadadMinor);
  assert.equal(allocated.sadadPosMinor, summary.sadadPosMinor);
  assert.equal(allocated.totalSalesMinor, summary.totalSalesMinor);
});

test('December 2026 is a half-open 06:00 Qatar window and leap February includes the 29th', () => {
  const december = report.resolveSalesPeriod({ kind: 'month', month: '2026-12' }, new Date('2027-01-02T12:00:00+03:00'));
  assert.equal(december.startAt, '2026-12-01T03:00:00.000Z');
  assert.equal(december.endAt, '2027-01-01T03:00:00.000Z');
  assert.equal(december.dates[0], '2026-12-01');
  assert.equal(december.dates.at(-1), '2026-12-31');
  const leap = report.resolveSalesPeriod({ kind: 'month', month: '2024-02' }, new Date('2024-03-02T12:00:00+03:00'));
  assert.equal(leap.dates.at(-1), '2024-02-29');
  assert.equal(leap.dates.length, 29);
});

test('empty range returns zeros without NaN', async () => {
  const result = await report.getSalesReport({ scope: all, period: { kind: 'custom', from: '2026-01-01', to: '2026-01-02' } }, new Date('2026-06-01T12:00:00+03:00'));
  assert.equal(result.totals.salesCount, 0);
  assert.equal(result.totals.netSalesMinor, 0);
  assert.equal(result.totals.averagePerSaleMinor, 0);
  assert.equal(result.days.length, 2);
  assert.ok(result.days.every((day) => day.salesCount === 0 && Number.isFinite(day.netSalesMinor)));
  assert.equal(Number.isNaN(result.totals.averagePerSaleMinor), false);
});

test('cash, card, counter Sadad and website Sadad land in one Sadad line', async () => {
  await insertOrder({ n: 1, method: 'cash', paidAt: at('2026-12-10T12:00:00+03:00'), createdAt: at('2026-12-10T11:50:00+03:00'), total: 4000 });
  await tender(1, 'cash', 4000);
  await insertOrder({ n: 2, method: 'card', paidAt: at('2026-12-10T13:00:00+03:00'), createdAt: at('2026-12-10T12:50:00+03:00'), total: 5000 });
  await tender(2, 'card', 5000);
  await insertOrder({ n: 3, method: 'sadad_app', paidAt: at('2026-12-10T14:00:00+03:00'), createdAt: at('2026-12-10T13:50:00+03:00'), total: 3000 });
  await insertOrder({ n: 4, method: 'sadad', paidAt: at('2026-12-10T15:00:00+03:00'), createdAt: at('2026-12-10T14:50:00+03:00'), total: 2000, surface: 'pickup' });
  const result = await report.getSalesReport({ scope: town, period: { kind: 'custom', from: '2026-12-10', to: '2026-12-10' } }, new Date('2026-12-11T12:00:00+03:00'));
  const pay = Object.fromEntries(result.totals.payments.map((line) => [line.key, line]));
  assert.equal(result.totals.salesCount, 4);
  assert.equal(result.totals.netSalesMinor, 14000);
  assert.equal(pay.cash.amountMinor, 4000);
  assert.equal(pay.card.amountMinor, 5000);
  assert.equal(pay.sadad.amountMinor, 5000);
  assert.equal(pay.sadad.count, 2);
  assert.equal(pay.sadad.label, 'Sadad');
  assert.equal(result.totals.payments.some((line) => line.key === 'pay_at_pickup'), false);
});

test('split tenders including same-kind splits count each tender line', async () => {
  await insertOrder({ n: 10, method: 'split', paidAt: at('2026-12-11T12:00:00+03:00'), createdAt: at('2026-12-11T11:50:00+03:00'), total: 5000 });
  await tender(10, 'cash', 2000, 0);
  await tender(10, 'cash', 3000, 1);
  const result = await report.getSalesReport({ scope: town, period: { kind: 'custom', from: '2026-12-11', to: '2026-12-11' } }, new Date('2026-12-12T12:00:00+03:00'));
  const cash = result.totals.payments.find((line) => line.key === 'cash')!;
  assert.equal(result.totals.salesCount, 1);
  assert.equal(cash.count, 2);
  assert.equal(cash.amountMinor, 5000);
  assert.equal(result.totals.netSalesMinor, 5000);
  assert.equal(result.totals.splitOrderCount, 1);
  assert.match(result.tables.find((table) => table.id === 'payments')?.note ?? '', /split-payment/);
});

test('line discounts, complimentary items, replaced discounts, order discounts and coupons', async () => {
  await insertOrder({
    n: 20, method: 'cash', paidAt: at('2026-12-12T12:00:00+03:00'), createdAt: at('2026-12-12T11:50:00+03:00'),
    total: 2500, coupon: 500, lines: [{ ...burger, unitMinor: 4000, totalMinor: 4000 }],
  });
  await tender(20, 'cash', 2500);
  await db.execute({
    sql: 'INSERT INTO order_edits(id,order_id,kind,line_id,payload,reason_code,before_total_minor,after_total_minor,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    args: ['e-20a', id(20), 'line_discount', 'L0', JSON.stringify({ kind: 'line_discount', lineId: 'L0', discount: { mode: 'amount', amountMinor: 1000 } }), 'goodwill', 4000, 3000, at('2026-12-12T11:55:00+03:00')],
  });
  await db.execute({
    sql: 'INSERT INTO order_edits(id,order_id,kind,line_id,payload,reason_code,before_total_minor,after_total_minor,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    args: ['e-20b', id(20), 'line_discount', 'L0', JSON.stringify({ kind: 'line_discount', lineId: 'L0', discount: { mode: 'amount', amountMinor: 500 } }), 'goodwill', 3000, 3500, at('2026-12-12T11:56:00+03:00')],
  });
  await db.execute({
    sql: 'INSERT INTO order_edits(id,order_id,kind,line_id,payload,reason_code,before_total_minor,after_total_minor,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    args: ['e-20c', id(20), 'order_discount', null, JSON.stringify({ kind: 'order_discount', discount: { mode: 'amount', amountMinor: 500 } }), 'loyalty', 3500, 3000, at('2026-12-12T11:57:00+03:00')],
  });
  await insertOrder({
    n: 21, method: 'cash', paidAt: at('2026-12-12T13:00:00+03:00'), createdAt: at('2026-12-12T12:50:00+03:00'),
    total: 0, lines: [{ ...burger, unitMinor: 4000, totalMinor: 4000 }],
  });
  await db.execute({
    sql: 'INSERT INTO order_edits(id,order_id,kind,line_id,payload,reason_code,before_total_minor,after_total_minor,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    args: ['e-21', id(21), 'compliment', 'L0', JSON.stringify({ kind: 'compliment', lineId: 'L0' }), 'goodwill', 4000, 0, at('2026-12-12T12:55:00+03:00')],
  });
  const result = await report.getSalesReport({ scope: town, period: { kind: 'custom', from: '2026-12-12', to: '2026-12-12' } }, new Date('2026-12-13T12:00:00+03:00'));
  assert.equal(result.totals.grossSalesMinor, 8000);
  assert.equal(result.totals.itemDiscountMinor, 500);
  assert.equal(result.totals.complimentaryMinor, 4000);
  assert.equal(result.totals.orderDiscountMinor, 500);
  assert.equal(result.totals.couponMinor, 500);
  assert.equal(result.totals.discountsAndCompsMinor, 5500);
  assert.equal(result.totals.netSalesMinor, 2500);
  assert.equal(result.totals.grossSalesMinor - result.totals.itemDiscountMinor - result.totals.complimentaryMinor - result.totals.orderDiscountMinor - result.totals.couponMinor + result.totals.legacyAdjustmentMinor, result.totals.netSalesMinor);
  assert.equal(result.warnings.length, 0);
});

test('voided lines are removed items, not discounts', async () => {
  await insertOrder({
    n: 22, method: 'cash', paidAt: at('2026-12-13T12:00:00+03:00'), createdAt: at('2026-12-13T11:50:00+03:00'),
    total: 4000, lines: [{ ...burger, quantity: 2, unitMinor: 4000, totalMinor: 8000 }],
  });
  await tender(22, 'cash', 4000);
  await db.execute({
    sql: 'INSERT INTO order_edits(id,order_id,kind,line_id,payload,reason_code,before_total_minor,after_total_minor,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    args: ['e-22', id(22), 'qty', 'L0', JSON.stringify({ kind: 'qty', lineId: 'L0', quantity: 1 }), 'customer_request', 8000, 4000, at('2026-12-13T11:55:00+03:00')],
  });
  const result = await report.getSalesReport({ scope: town, period: { kind: 'custom', from: '2026-12-13', to: '2026-12-13' } }, new Date('2026-12-14T12:00:00+03:00'));
  assert.equal(result.totals.itemDiscountMinor, 0);
  assert.equal(result.totals.grossSalesMinor, 4000);
  assert.equal(result.totals.netSalesMinor, 4000);
});

test('unpaid, failed, cancelled, voids, refunds, mock and late payments stay out of sales', async () => {
  await insertOrder({ n: 30, method: 'sadad', paidAt: null, createdAt: at('2026-12-14T12:00:00+03:00'), total: 1500, status: 'placed', surface: 'pickup' });
  await insertOrder({ n: 31, method: 'sadad', paidAt: null, createdAt: at('2026-12-14T12:10:00+03:00'), total: 1600, status: 'cancelled', surface: 'pickup' });
  await insertOrder({ n: 32, method: 'cash', paidAt: at('2026-12-14T13:00:00+03:00'), createdAt: at('2026-12-14T12:50:00+03:00'), total: 1700, voidedAt: at('2026-12-14T18:00:00+03:00') });
  await tender(32, 'cash', 1700);
  await insertOrder({ n: 33, method: 'cash', paidAt: at('2026-12-01T13:00:00+03:00'), createdAt: at('2026-12-01T12:50:00+03:00'), total: 1800, status: 'refunded', refundedAt: at('2026-12-14T19:00:00+03:00') });
  await tender(33, 'cash', 1800);
  await insertOrder({ n: 34, method: 'mock', paidAt: at('2026-12-14T14:00:00+03:00'), createdAt: at('2026-12-14T13:50:00+03:00'), total: 1900, surface: 'pickup' });
  await insertOrder({ n: 35, method: 'sadad', paidAt: at('2026-12-14T15:00:00+03:00'), createdAt: at('2026-12-14T14:50:00+03:00'), total: 2100, status: 'cancelled', surface: 'pickup' });
  await db.execute({
    sql: `INSERT INTO payment_events(id,order_id,provider,kind,our_status,amount_minor,recorded_at,event_key) VALUES (?,?,?,?,?,?,?,?)`,
    args: ['pe-1', id(35), 'sadad', 'late_paid', 'paid', 2100, at('2026-12-14T15:00:00+03:00'), 'late-1'],
  });
  await db.execute({
    sql: `INSERT INTO payment_events(id,order_id,provider,kind,our_status,amount_minor,recorded_at,event_key) VALUES (?,?,?,?,?,?,?,?)`,
    args: ['pe-2', id(35), 'sadad', 'late_paid', 'paid', 2100, at('2026-12-14T15:01:00+03:00'), 'late-2'],
  });
  await db.execute({
    sql: `INSERT INTO payment_events(id,order_id,provider,kind,our_status,amount_minor,recorded_at,event_key) VALUES (?,?,?,?,?,?,?,?)`,
    args: ['pe-3', id(30), 'sadad', 'mode_mismatch', 'failed', 1500, at('2026-12-14T12:05:00+03:00'), 'mismatch-1'],
  });
  await db.execute({
    sql: `INSERT INTO payment_attempts(id,order_id,provider,reference,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`,
    args: ['pa-30', id(30), 'sadad', 'FAIL-30', 'failed', at('2026-12-14T12:05:00+03:00'), at('2026-12-14T12:05:00+03:00')],
  });
  const result = await report.getSalesReport({ scope: town, period: { kind: 'custom', from: '2026-12-14', to: '2026-12-14' } }, new Date('2026-12-15T12:00:00+03:00'));
  assert.equal(result.totals.salesCount, 0);
  assert.equal(result.totals.netSalesMinor, 0);
  assert.equal(result.unpaid.count, 1);
  assert.equal(result.voids.count, 1);
  assert.equal(result.voids.amountMinor, 1700);
  assert.equal(result.refunds.count, 1);
  assert.equal(result.refunds.amountMinor, 1800);
  assert.equal(result.mockExcluded.count, 1);
  assert.equal(result.latePayments.count, 1);
  assert.equal(result.latePayments.amountMinor, 2100);
});

test('Qatar 05:59:59 belongs to the previous business day and 06:00 starts the next', async () => {
  await insertOrder({ n: 40, method: 'cash', paidAt: at('2026-12-16T05:59:59+03:00'), createdAt: at('2026-12-15T23:00:00+03:00'), total: 1100 });
  await tender(40, 'cash', 1100);
  await insertOrder({ n: 41, method: 'cash', paidAt: at('2026-12-16T06:00:00+03:00'), createdAt: at('2026-12-16T05:50:00+03:00'), total: 1200 });
  await tender(41, 'cash', 1200);
  await insertOrder({ n: 42, method: 'cash', paidAt: at('2026-12-16T01:00:00+03:00'), createdAt: at('2026-12-15T23:30:00+03:00'), total: 1300 });
  await tender(42, 'cash', 1300);
  const previous = await report.getSalesReport({ scope: town, period: { kind: 'custom', from: '2026-12-15', to: '2026-12-15' } }, new Date('2026-12-17T12:00:00+03:00'));
  const next = await report.getSalesReport({ scope: town, period: { kind: 'custom', from: '2026-12-16', to: '2026-12-16' } }, new Date('2026-12-17T12:00:00+03:00'));
  assert.equal(previous.totals.salesCount, 2);
  assert.equal(previous.totals.netSalesMinor, 2400);
  assert.equal(next.totals.salesCount, 1);
  assert.equal(next.totals.netSalesMinor, 1200);
});

test('two branches and All branches add up, and a later-month refund stays out of the sale month', async () => {
  await insertOrder({ n: 50, branch: 'al-thumama', method: 'card', paidAt: at('2026-11-20T12:00:00+03:00'), createdAt: at('2026-11-20T11:50:00+03:00'), total: 2200 });
  await tender(50, 'card', 2200);
  await insertOrder({ n: 51, branch: 'down-town', method: 'cash', paidAt: at('2026-11-20T13:00:00+03:00'), createdAt: at('2026-11-20T12:50:00+03:00'), total: 2300, status: 'refunded', refundedAt: at('2026-12-02T12:00:00+03:00') });
  await tender(51, 'cash', 2300);
  const november = await report.getSalesReport({ scope: all, period: { kind: 'month', month: '2026-11' } }, new Date('2026-12-15T12:00:00+03:00'));
  const townOnly = await report.getSalesReport({ scope: all, branch: 'down-town', period: { kind: 'month', month: '2026-11' } }, new Date('2026-12-15T12:00:00+03:00'));
  assert.equal(november.totals.netSalesMinor, 2200);
  assert.equal(november.branches.reduce((sum, row) => sum + row.netSalesMinor, 0), 2200);
  assert.equal(townOnly.totals.netSalesMinor, 0);
  const december = await report.getSalesReport({ scope: town, period: { kind: 'month', month: '2026-12' } }, new Date('2026-12-15T12:00:00+03:00'));
  assert.equal(december.refunds.amountMinor >= 2300, true);
});

test('post-payment adjustments keep recorded tenders and explain the payment bridge', async () => {
  await insertOrder({
    n: 70, method: 'cash', paidAt: at('2026-12-17T12:00:00+03:00'), createdAt: at('2026-12-17T11:50:00+03:00'),
    total: 3000, status: 'preparing', lines: [{ ...burger, unitMinor: 4000, totalMinor: 4000 }],
  });
  await tender(70, 'cash', 4000);
  await db.execute({
    sql: 'INSERT INTO order_edits(id,order_id,kind,line_id,payload,reason_code,before_total_minor,after_total_minor,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    args: ['e-70', id(70), 'qty', 'L0', JSON.stringify({ kind: 'qty', lineId: 'L0', quantity: 1 }), 'customer_request', 4000, 3000, at('2026-12-17T12:05:00+03:00')],
  });
  await db.execute({
    sql: 'UPDATE orders SET snapshot=? WHERE id=?',
    args: [JSON.stringify({ lines: [{ ...burger, quantity: 1, unitMinor: 3000, totalMinor: 3000 }] }), id(70)],
  });
  await db.execute({
    sql: 'INSERT INTO order_adjustments(id,order_id,edit_id,amount_minor,created_at,settled_at) VALUES (?,?,?,?,?,?)',
    args: ['adj-70', id(70), 'e-70', 1000, at('2026-12-17T12:05:00+03:00'), null],
  });
  const result = await report.getSalesReport({ scope: town, period: { kind: 'custom', from: '2026-12-17', to: '2026-12-17' } }, new Date('2026-12-18T12:00:00+03:00'));
  assert.equal(result.totals.netSalesMinor, 3000);
  assert.equal(result.totals.payments.find((line) => line.key === 'cash')?.amountMinor, 4000);
  assert.equal(result.totals.recordedPaymentsMinor, 4000);
  assert.equal(result.totals.paymentAdjustmentsMinor, 1000);
  assert.equal(result.totals.owedBackMinor, 1000);
  assert.equal(result.unexplainedBridge.length, 0);
});

test('payment correction rewrites tenders and the report uses the current method', async () => {
  await insertOrder({ n: 71, method: 'card', paidAt: at('2026-12-18T12:00:00+03:00'), createdAt: at('2026-12-18T11:50:00+03:00'), total: 2600 });
  await tender(71, 'cash', 2600);
  await db.execute({ sql: 'UPDATE orders SET payment_method=? WHERE id=?', args: ['cash', id(71)] });
  const result = await report.getSalesReport({ scope: town, period: { kind: 'custom', from: '2026-12-18', to: '2026-12-18' } }, new Date('2026-12-19T12:00:00+03:00'));
  assert.equal(result.totals.payments.find((line) => line.key === 'cash')?.amountMinor, 2600);
  assert.equal(result.totals.payments.find((line) => line.key === 'card')?.amountMinor, 0);
  assert.equal(result.totals.netSalesMinor, 2600);
});

test('pay at pickup appears only when it has data', async () => {
  await insertOrder({ n: 72, method: 'pay_at_pickup', paidAt: at('2026-12-19T12:00:00+03:00'), createdAt: at('2026-12-19T11:50:00+03:00'), total: 1800, surface: 'pickup' });
  const result = await report.getSalesReport({ scope: town, period: { kind: 'custom', from: '2026-12-19', to: '2026-12-19' } }, new Date('2026-12-20T12:00:00+03:00'));
  assert.equal(result.totals.payments.find((line) => line.key === 'pay_at_pickup')?.amountMinor, 1800);
  assert.equal(result.totals.salesCount, 1);
});

test('paid_at range queries can use the sales report indexes', async () => {
  const plan = await db.execute({
    sql: 'EXPLAIN QUERY PLAN SELECT id FROM orders WHERE branch_id=? AND paid_at>=? AND paid_at<?',
    args: ['down-town', '2026-12-01T03:00:00.000Z', '2027-01-01T03:00:00.000Z'],
  });
  const details = plan.rows.map((row) => String(row.detail)).join('\n');
  assert.match(details, /orders_branch_paid_at|orders_paid_at/);
});

test('month-end 05:59:59 stays in December and a future start is rejected', async () => {
  await insertOrder({ n: 60, method: 'cash', paidAt: at('2027-01-01T05:59:59+03:00'), createdAt: at('2026-12-31T23:00:00+03:00'), total: 1400 });
  await tender(60, 'cash', 1400);
  const december = await report.getSalesReport({ scope: town, period: { kind: 'month', month: '2026-12' } }, new Date('2027-01-02T12:00:00+03:00'));
  assert.equal(december.days.find((day) => day.date === '2026-12-31')?.netSalesMinor, 1400);
  assert.throws(() => report.resolveSalesPeriod({ kind: 'custom', from: '2027-02-01', to: '2027-02-02' }, new Date('2027-01-02T12:00:00+03:00')));
});

test('section totals equal net sales and discount breakdowns match the summary', async () => {
  const result = await report.getSalesReport({ scope: town, period: { kind: 'custom', from: '2026-12-12', to: '2026-12-12' } }, new Date('2026-12-13T12:00:00+03:00'));
  const net = result.totals.netSalesMinor;
  assert.equal(result.totals.grossSalesMinor - result.totals.discountsAndCompsMinor + result.totals.legacyAdjustmentMinor, net);
  assert.equal(result.channels.reduce((sum, row) => sum + row.netSalesMinor, 0), net);
  assert.equal(result.days.reduce((sum, row) => sum + row.netSalesMinor, 0), net);
  assert.equal(result.hours.reduce((sum, row) => sum + row.salesMinor, 0), net);
  assert.equal(result.weekdays.reduce((sum, row) => sum + row.salesMinor, 0), net);
  const items = result.tables.find((table) => table.id === 'items');
  const categories = result.tables.find((table) => table.id === 'categories');
  const cashiers = result.tables.find((table) => table.id === 'cashiers');
  const coupons = result.tables.find((table) => table.id === 'coupons');
  const reasons = result.tables.find((table) => table.id === 'discount-reasons');
  assert.equal(items?.rows.at(-1)?.values.at(-1), net);
  assert.equal(categories?.rows.at(-1)?.values[4], net);
  assert.equal(cashiers?.rows.at(-1)?.values.at(-1), result.totals.recordedPaymentsMinor);
  assert.equal(coupons?.rows.at(-1)?.values[3], result.totals.couponMinor);
  assert.equal(reasons?.rows.at(-1)?.values[1], result.totals.itemDiscountMinor + result.totals.complimentaryMinor + result.totals.orderDiscountMinor);
  assert.equal(result.totals.recordedPaymentsMinor - result.totals.paymentAdjustmentsMinor, net);
  assert.ok(result.channels.some((row) => row.key === 'staff' && row.salesCount > 0));
  assert.equal(result.totals.zeroValueOrderCount, 1);
  assert.match(result.tables.find((table) => table.id === 'payments')?.note ?? '', /zero-value/);
});

test('channels, edits, coupons, deleted dishes, purged orders and choices stay consistent', async () => {
  await insertOrder({
    n: 80, method: 'cash', paidAt: at('2026-12-20T12:00:00+03:00'), createdAt: at('2026-12-20T11:50:00+03:00'),
    total: 4500, surface: 'staff', createdBy: 'cashier1', paidBy: 'cashier1',
    lines: [{ ...burger, unitMinor: 4000, totalMinor: 4000, categoryName: 'Mains', selection: { extras: ['spicy-mayo'] }, extras: [{ id: 'spicy-mayo', name: 'Spicy mayo' }], kind: { type: 'addons', extras: [{ id: 'spicy-mayo', name: 'Spicy mayo' }] } }],
  });
  await tender(80, 'cash', 4500);
  await db.execute({
    sql: 'INSERT INTO order_edits(id,order_id,kind,line_id,payload,reason_code,actor,before_total_minor,after_total_minor,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    args: ['e-80a', id(80), 'add_item', null, JSON.stringify({ kind: 'add_item', line: { id: 'A1', dishId: 'gone-dish', name: 'Old sauce', nameAr: 'صوص', quantity: 1, unitMinor: 500, note: '', voided: false, compliment: false, discount: null, selection: {}, categoryName: 'Sauces', categoryNameAr: 'صلصات', categoryOrder: 1 } }), 'customer_request', 'cashier1', 4000, 4500, at('2026-12-20T11:55:00+03:00')],
  });
  await insertOrder({
    n: 81, method: 'sadad', paidAt: at('2026-12-20T13:00:00+03:00'), createdAt: at('2026-12-20T12:50:00+03:00'),
    total: 3000, surface: 'pickup', coupon: 500,
    lines: [{ dishId: 'retired-roll', name: 'Retired roll', nameAr: 'رول', quantity: 1, unitMinor: 3500, totalMinor: 3500, selection: { protein: 'salmon' }, kind: { type: 'roll', proteins: [{ id: 'salmon', name: 'Salmon' }] } }],
  });
  await db.execute({ sql: 'UPDATE orders SET snapshot=? WHERE id=?', args: [JSON.stringify({ lines: [{ dishId: 'retired-roll', name: 'Retired roll', nameAr: 'رول', quantity: 1, unitMinor: 3500, totalMinor: 3500, selection: { protein: 'salmon' }, kind: { type: 'roll', proteins: [{ id: 'salmon', name: 'Salmon' }] } }], coupon: { code: 'SAVE2', kind: 'amount', discountMinor: 500 } }), id(81)] });
  await insertOrder({
    n: 82, method: 'card', paidAt: at('2026-12-20T14:00:00+03:00'), createdAt: at('2026-12-20T13:50:00+03:00'),
    total: 2000, surface: 'pickup', coupon: 0,
    lines: [{ ...burger, dishId: 'sushinaa-burger', unitMinor: 2500, totalMinor: 2500 }],
  });
  await tender(82, 'card', 2000);
  await db.execute({ sql: 'UPDATE orders SET snapshot=? WHERE id=?', args: [JSON.stringify({ lines: [{ ...burger, unitMinor: 2500, totalMinor: 2500 }], coupon: { code: 'SAVE3', kind: 'percent', discountMinor: 500 } }), id(82)] });
  await insertOrder({ n: 83, method: 'cash', paidAt: at('2026-12-20T15:00:00+03:00'), createdAt: at('2026-12-20T14:50:00+03:00'), total: 1000 });
  await tender(83, 'cash', 1000);
  await db.execute({ sql: 'DELETE FROM order_tenders WHERE order_id=?', args: [id(83)] });
  await db.execute({ sql: 'DELETE FROM orders WHERE id=?', args: [id(83)] });

  const result = await report.getSalesReport({ scope: town, period: { kind: 'custom', from: '2026-12-20', to: '2026-12-20' } }, new Date('2026-12-21T12:00:00+03:00'));
  assert.equal(result.totals.salesCount, 3);
  assert.equal(result.channels.find((row) => row.key === 'staff')?.netSalesMinor, 4500);
  assert.equal(result.channels.find((row) => row.key === 'pickup')?.label, 'Website car pickup');
  assert.equal(result.channels.find((row) => row.key === 'pickup')?.netSalesMinor, 5000);
  assert.equal(result.channels.reduce((sum, row) => sum + row.netSalesMinor, 0), result.totals.netSalesMinor);
  assert.equal(result.totals.couponMinor, 1000);
  const coupons = result.tables.find((table) => table.id === 'coupons');
  assert.equal(coupons?.rows.filter((row) => !row.total).length, 2);
  assert.equal(coupons?.rows.at(-1)?.values[3], 1000);
  const items = result.tables.find((table) => table.id === 'items');
  assert.ok(items?.rows.some((row) => row.values[1] === 'Retired roll'));
  assert.ok(items?.rows.some((row) => row.values[0] === 'Other items' && row.values[1] === 'Retired roll'));
  const paid = result.tables.find((table) => table.id === 'paid-addons');
  assert.ok(paid?.rows.some((row) => row.values[0] === 'Spicy mayo'));
  assert.ok(paid?.rows.some((row) => row.values[0] === 'Old sauce'));
  assert.equal(paid?.rows.some((row) => row.values[0] === 'Burger'), false);
  const choices = result.tables.find((table) => table.id === 'choices');
  assert.ok(choices?.rows.some((row) => row.values[0] === 'Salmon'));
  assert.equal(result.tables.find((table) => table.id === 'items')?.rows.at(-1)?.values.at(-1), result.totals.netSalesMinor);
  assert.equal(result.branches.reduce((sum, row) => sum + row.netSalesMinor, 0), result.totals.netSalesMinor);
});
