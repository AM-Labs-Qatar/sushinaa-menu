import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareTestDb } from './helpers/test-db';
import { menuSchema } from '../src/cms/schema';
import { defaultSelection, unitPrice } from '../src/ordering/price';
import { withOrderingMode } from '../src/branches/ordering-modes';
import { quoteOrder } from '../src/ordering/checkout/quote';
import { checkoutSchema } from '../src/ordering/checkout/validation';

let db: typeof import('../src/cms/db')['db'];
let createStaffOrder: typeof import('../src/ordering/staff-create')['createStaffOrder'];
let persistPendingOrder: typeof import('../src/ordering/checkout/repository')['persistPendingOrder'];
let checkoutRequestHash: typeof import('../src/ordering/checkout/repository')['checkoutRequestHash'];
let settlePayment: typeof import('../src/ordering/payments')['settlePayment'];
let transitionOrder: typeof import('../src/ordering/orders')['transitionOrder'];
let applyOrderEdit: typeof import('../src/ordering/order-edits')['applyOrderEdit'];
let correctPaymentMethod: typeof import('../src/ordering/payment-correction')['correctPaymentMethod'];
let openShift: typeof import('../src/ordering/shifts')['openShift'];
let closeShift: typeof import('../src/ordering/shifts')['closeShift'];
let closeBusinessDay: typeof import('../src/ordering/shifts')['closeBusinessDay'];
let getClosedShift: typeof import('../src/ordering/shifts')['getClosedShift'];
let getClosedBusinessDay: typeof import('../src/ordering/shifts')['getClosedBusinessDay'];
let getSalesReport: typeof import('../src/ordering/sales-report')['getSalesReport'];
let recordCashMovement: typeof import('../src/ordering/shifts')['recordCashMovement'];
let dir: string;

const baseMenu = menuSchema.parse(JSON.parse(readFileSync('data/initial-menu.json', 'utf8')));
const menu = {
  ...baseMenu,
  branches: baseMenu.branches.map((branch) => ({
    ...branch,
    hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
    orderingModes: withOrderingMode(branch.orderingModes ?? ['pickup'], 'staff', true),
  })),
};
const dish = menu.dishes.find(
  (item) => item.channels.pickup.visible && item.channels.pickup.available && item.kind.type === 'simple' && unitPrice(item, defaultSelection(item)) > 0,
);
if (!dish) throw new Error('fixture menu has no priced simple dish');
const selection = defaultSelection(dish);
const unit = Math.round(unitPrice(dish, selection) * 100);
const ctx = { actor: 'cashier1', ip: '127.0.0.1', userAgent: 'test' };
const adminCtx = { actor: 'admin1', ip: '127.0.0.1', userAgent: 'test' };
const scope = { kind: 'branch' as const, branchId: 'down-town' as const };
const day = '2026-10-23';
const t = (iso: string) => new Date(iso);

async function punchAndCollect(
  plate: string,
  key: string,
  at: Date,
  tender: { kind: 'cash' | 'card' | 'sadad_app'; amountMinor: number; cardLast4?: string },
) {
  const order = await createStaffOrder(
    { branchId: 'down-town', plate, phone: '', instructions: '', couponCode: '', idempotencyKey: key, lines: [{ dishId: dish!.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }] },
    menu, 1, scope, ctx, ctx.actor, at,
  );
  const tenders = tender.kind === 'sadad_app'
    ? [{ kind: 'sadad_app' as const, amountMinor: tender.amountMinor }]
    : [tender];
  await transitionOrder(scope, order.id, { expected: 'preparing', to: 'completed', tenders }, ctx, new Date(at.getTime() + 60_000), 'branch_staff');
  return order;
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sn-sales-recon-'));
  process.env.CMS_DATABASE_URL = `file:${dir}/menu.db`;
  process.env.VERCEL = '';
  process.env.VERCEL_ENV = '';
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  ({ db } = await import('../src/cms/db'));
  await db.execute({ sql: 'INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)', args: [JSON.stringify(menu)] });
  ({ createStaffOrder } = await import('../src/ordering/staff-create'));
  ({ persistPendingOrder, checkoutRequestHash } = await import('../src/ordering/checkout/repository'));
  ({ settlePayment } = await import('../src/ordering/payments'));
  ({ transitionOrder } = await import('../src/ordering/orders'));
  ({ applyOrderEdit } = await import('../src/ordering/order-edits'));
  ({ correctPaymentMethod } = await import('../src/ordering/payment-correction'));
  ({ openShift, closeShift, closeBusinessDay, getClosedShift, getClosedBusinessDay } = await import('../src/ordering/shifts'));
  ({ getSalesReport } = await import('../src/ordering/sales-report'));
  ({ recordCashMovement } = await import('../src/ordering/shifts'));
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('report payments match closed shifts and End of day, and the bridge explains later differences', async () => {
  const opened = await openShift(scope, { branchId: 'down-town', openingFloatMinor: 10000 }, ctx, t('2026-10-23T09:00:00Z'));
  const cash = await punchAndCollect('Q20001', 'rc-1', t('2026-10-23T09:05:00Z'), { kind: 'cash', amountMinor: unit });
  await punchAndCollect('Q20002', 'rc-2', t('2026-10-23T09:10:00Z'), { kind: 'card', amountMinor: unit, cardLast4: '4242' });
  await punchAndCollect('Q20003', 'rc-3', t('2026-10-23T09:15:00Z'), { kind: 'sadad_app', amountMinor: unit });
  const closed = await closeShift(scope, opened.id, { countedCashMinor: 10000 + unit, countedCardMinor: unit }, ctx, t('2026-10-23T09:30:00Z'));
  const dayClose = await closeBusinessDay(scope, { branchId: 'down-town' }, adminCtx, 'admin', t('2026-10-23T09:31:00Z'));

  const reportNow = t('2026-10-23T18:00:00+03:00');
  let report = await getSalesReport({ scope, period: { kind: 'custom', from: day, to: day } }, reportNow);
  const shift = await getClosedShift('admin', closed.id);
  const endOfDay = await getClosedBusinessDay('admin', dayClose.id);
  assert.equal(report.totals.salesCount, shift.summary!.orderCount);
  assert.equal(report.totals.salesCount, endOfDay.summary.orderCount);
  assert.equal(report.totals.payments.find((line) => line.key === 'cash')?.amountMinor, shift.summary!.cashMinor);
  assert.equal(report.totals.payments.find((line) => line.key === 'card')?.amountMinor, shift.summary!.cardMinor);
  assert.equal(
    report.totals.payments.find((line) => line.key === 'sadad')?.amountMinor,
    shift.summary!.sadadPosMinor + shift.summary!.sadadMinor,
  );
  assert.equal(
    endOfDay.summary.sadadPosMinor + endOfDay.summary.sadadMinor,
    report.totals.payments.find((line) => line.key === 'sadad')?.amountMinor,
  );
  for (const line of report.reconciliation.lines) {
    assert.equal(
      line.savedClosedMinor + line.openShiftMinor + line.outsideShiftMinor + line.crossingBoundaryMinor + line.afterCloseMinor,
      line.reportMinor,
    );
  }

  const input = checkoutSchema.parse({
    branchId: 'down-town',
    customer: { name: 'Guest', phone: '+97455551234', brand: 'toyota', plate: 'Q20004', colour: '', car: '', instructions: '' },
    lines: [{ dishId: dish!.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }],
  });
  const snapshot = await quoteOrder(input, menu, t('2026-10-23T10:00:00Z'));
  const pending = await persistPendingOrder('recon-session', 'web-1', checkoutRequestHash(input, 'sadad'), snapshot, 1, 'sadad');
  assert.equal(await settlePayment(pending.id, { provider: 'sadad', reference: 'SADAD-1', type: 'paid' }, { method: 'sadad' }, t('2026-10-23T10:01:00Z')), true);

  await transitionOrder({ kind: 'all' }, cash.id, { expected: 'completed', to: 'refunded', reason: 'customer_request', refundHandled: true }, adminCtx, t('2026-10-23T11:00:00Z'), 'admin');
  const cardOrder = (await db.execute({ sql: "SELECT id FROM orders WHERE car_plate='Q20002'" })).rows[0];
  await correctPaymentMethod(scope, String(cardOrder.id), { tenders: [{ kind: 'cash', amountMinor: unit }], reason: 'keyed cash by mistake' }, adminCtx, 'admin');

  report = await getSalesReport({ scope, period: { kind: 'custom', from: day, to: day } }, t('2026-10-23T18:00:00+03:00'));
  assert.equal(report.totals.payments.find((line) => line.key === 'sadad')!.amountMinor, unit * 2);
  assert.equal(report.refunds.count, 1);
  const cashLine = report.reconciliation.lines.find((line) => line.key === 'cash')!;
  const cardLine = report.reconciliation.lines.find((line) => line.key === 'card')!;
  const sadadLine = report.reconciliation.lines.find((line) => line.key === 'sadad')!;
  assert.equal(sadadLine.outsideShiftMinor, unit);
  assert.equal(cashLine.afterCloseMinor, 0);
  assert.equal(cardLine.afterCloseMinor, -unit);
  for (const line of report.reconciliation.lines) {
    assert.equal(
      line.savedClosedMinor + line.openShiftMinor + line.outsideShiftMinor + line.crossingBoundaryMinor + line.afterCloseMinor,
      line.reportMinor,
    );
  }
  assert.equal(report.days.reduce((sum, row) => sum + row.netSalesMinor, 0), report.totals.netSalesMinor);
  assert.equal(report.branches.reduce((sum, row) => sum + row.netSalesMinor, 0), report.totals.netSalesMinor);
});

test('paid order edited after payment keeps original cash tender in the report', async () => {
  const opened = await openShift(scope, { branchId: 'down-town', openingFloatMinor: 0 }, ctx, t('2026-10-24T09:00:00Z'));
  const order = await createStaffOrder(
    { branchId: 'down-town', plate: 'Q20005', phone: '', instructions: '', couponCode: '', idempotencyKey: 'edit-1', lines: [{ dishId: dish!.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }] },
    menu, 1, scope, ctx, ctx.actor, t('2026-10-24T09:05:00Z'),
  );
  await db.execute({
    sql: 'UPDATE orders SET paid_at=?, payment_method=? WHERE id=?',
    args: ['2026-10-24T09:06:00.000Z', 'cash', order.id],
  });
  await db.execute({
    sql: 'INSERT INTO order_tenders (id, order_id, kind, amount_minor, created_at) VALUES (?,?,?,?,?)',
    args: ['t-edit-1', order.id, 'cash', unit, '2026-10-24T09:06:00.000Z'],
  });
  await applyOrderEdit(scope, order.id, { kind: 'line_price', lineId: 'L0', unitMinor: unit - 100, reasonCode: 'goodwill' }, adminCtx, 'admin', t('2026-10-24T09:07:00Z'));
  await closeShift(scope, opened.id, { countedCashMinor: unit, countedCardMinor: 0 }, ctx, t('2026-10-24T09:10:00Z'));
  await closeBusinessDay(scope, { branchId: 'down-town' }, adminCtx, 'admin', t('2026-10-24T09:11:00Z'));
  const report = await getSalesReport({ scope, period: { kind: 'custom', from: '2026-10-24', to: '2026-10-24' } }, t('2026-10-24T18:00:00+03:00'));
  assert.equal(report.totals.netSalesMinor, unit - 100);
  assert.equal(report.totals.payments.find((line) => line.key === 'cash')?.amountMinor, unit);
  assert.equal(report.totals.paymentAdjustmentsMinor, 100);
  assert.equal(report.totals.owedBackMinor, 100);
  assert.equal(report.unexplainedBridge.length, 0);
});

test('closed shift cash movements appear in the cash drawer summary', async () => {
  const opened = await openShift(scope, { branchId: 'down-town', openingFloatMinor: 5000 }, ctx, t('2026-10-25T09:00:00Z'));
  await recordCashMovement(scope, opened.id, { kind: 'pay_in', amountMinor: 1500, reason: 'Change from the safe' }, ctx, { role: 'admin' }, t('2026-10-25T09:02:00Z'));
  await closeShift(scope, opened.id, { countedCashMinor: 6500, countedCardMinor: 0 }, ctx, t('2026-10-25T09:10:00Z'));
  const report = await getSalesReport({ scope, period: { kind: 'custom', from: '2026-10-25', to: '2026-10-25' } }, t('2026-10-25T18:00:00+03:00'));
  const drawer = report.tables.find((table) => table.id === 'cash-drawer');
  assert.ok(drawer);
  assert.equal(drawer?.rows[0]?.values[1], 5000);
  assert.equal(drawer?.rows[0]?.values[2], 1500);
  assert.equal(drawer?.rows[0]?.values[6], 6500);
});
