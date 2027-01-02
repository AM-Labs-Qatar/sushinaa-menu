import { BRANCHES, type BranchId } from '@/branches/branches';
import { db } from '@/cms/db';
import type { DbRow } from '@/cms/sql';
import { initOrders } from './checkout/repository';
import { applyEdits, linesFromSnapshot, type ResolvedEdit } from './edits';
import { OrderError } from './errors';
import { operationScope } from './operations-calendar';
import type { BranchScope } from './scope';
import {
  allocateShiftPayments,
  BUSINESS_DAY_CUTOFF_HOUR,
  normalizeShiftSummary,
  qatarBusinessDate,
  type ShiftOrderFact,
  type ShiftTenderFact,
} from './shift-math';
import { CMS_KITCHEN, NOT_CANCELLED, NOT_VOIDED } from './visibility';

const DAY_MS = 86_400_000;
const CHUNK_MS = 7 * DAY_MS;
const MONTH = /^\d{4}-\d{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const SALES_DAY_CONVENTION =
  'Business day runs from 06:00 Asia/Qatar to 06:00 the next day.';

export type SalesReportPeriod =
  | { kind: 'month'; month: string }
  | { kind: 'custom'; from: string; to: string };

export type ReportPaymentKey = 'cash' | 'card' | 'sadad' | 'pay_at_pickup';

export type ReportPaymentLine = {
  key: ReportPaymentKey;
  label: string;
  labelAr: string;
  count: number;
  amountMinor: number;
};

export type SalesReportDay = {
  date: string;
  salesCount: number;
  complimentaryCount: number;
  itemDiscountMinor: number;
  complimentaryMinor: number;
  netSalesMinor: number;
  orderDiscountMinor: number;
  couponMinor: number;
  discountMinor: number;
  finalSalesMinor: number;
  payments: ReportPaymentLine[];
  recordedPaymentsMinor: number;
  voidCount: number;
  voidMinor: number;
  refundCount: number;
  refundMinor: number;
};

export type SalesReportBranch = {
  branchId: BranchId;
  salesCount: number;
  finalSalesMinor: number;
  payments: ReportPaymentLine[];
  recordedPaymentsMinor: number;
};

export type SalesReportBranchDay = SalesReportDay & { branchId: BranchId };

export type SalesReportTotals = {
  salesCount: number;
  complimentaryCount: number;
  itemDiscountMinor: number;
  complimentaryMinor: number;
  netSalesMinor: number;
  taxRecorded: false;
  orderDiscountMinor: number;
  couponMinor: number;
  discountMinor: number;
  surchargeRecorded: false;
  roundOffRecorded: false;
  gratuityRecorded: false;
  finalSalesMinor: number;
  averagePerSaleMinor: number;
  payments: ReportPaymentLine[];
  recordedPaymentsMinor: number;
  paymentBridgeMinor: number;
  settledAdjustmentMinor: number;
  owedBackMinor: number;
};

export type SalesReportWarning = {
  orderId: string;
  orderNumber: number | null;
  storedTotalMinor: number;
  replayedTotalMinor: number;
};

export type SalesReportBridgeGap = {
  orderId: string;
  orderNumber: number | null;
  recordedMinor: number;
  totalMinor: number;
  differenceMinor: number;
};

export type SalesReportReconciliationLine = {
  key: ReportPaymentKey;
  savedClosedMinor: number;
  openShiftMinor: number;
  outsideShiftMinor: number;
  crossingBoundaryMinor: number;
  afterCloseMinor: number;
  reportMinor: number;
};

export type SalesReport = {
  generatedAt: string;
  testEnvironment: boolean;
  provisional: boolean;
  period: {
    from: string;
    to: string;
    startAt: string;
    endAt: string;
    dataEndAt: string;
    convention: string;
  };
  totals: SalesReportTotals;
  days: SalesReportDay[];
  branches: SalesReportBranch[];
  branchDays: SalesReportBranchDay[];
  hours: { key: string; salesMinor: number; salesCount: number }[];
  voids: { count: number; amountMinor: number; basis: string };
  refunds: { count: number; amountMinor: number; basis: string };
  unpaid: { count: number; amountMinor: number };
  latePayments: { count: number; amountMinor: number };
  mockExcluded: { count: number; amountMinor: number };
  warnings: SalesReportWarning[];
  unexplainedBridge: SalesReportBridgeGap[];
  reconciliation: {
    closedShiftCount: number;
    closedDayCount: number;
    openShiftCount: number;
    lines: SalesReportReconciliationLine[];
  };
};

type PaymentBag = Record<ReportPaymentKey, { count: number; amountMinor: number }>;

type CountedOrder = {
  id: string;
  orderNumber: number | null;
  branchId: BranchId;
  paymentMethod: string;
  totalMinor: number;
  paidAt: string;
  snapshot: string;
  businessDate: string;
};

const PAYMENT_META: Record<ReportPaymentKey, { label: string; labelAr: string }> = {
  cash: { label: 'Cash', labelAr: 'نقد' },
  card: { label: 'Card', labelAr: 'بطاقة' },
  sadad: { label: 'Sadad', labelAr: 'سداد' },
  pay_at_pickup: { label: 'Pay at pickup', labelAr: 'الدفع عند الاستلام' },
};

function emptyBag(): PaymentBag {
  return {
    cash: { count: 0, amountMinor: 0 },
    card: { count: 0, amountMinor: 0 },
    sadad: { count: 0, amountMinor: 0 },
    pay_at_pickup: { count: 0, amountMinor: 0 },
  };
}

function addBag(target: PaymentBag, source: PaymentBag) {
  for (const key of Object.keys(target) as ReportPaymentKey[]) {
    target[key].count += source[key].count;
    target[key].amountMinor += source[key].amountMinor;
  }
}

function bagFromAllocation(allocated: ReturnType<typeof allocateShiftPayments>, orders: readonly CountedOrder[]): PaymentBag {
  const bag = emptyBag();
  bag.cash = { count: allocated.cashCount, amountMinor: allocated.cashMinor };
  bag.card = { count: allocated.cardCount, amountMinor: allocated.cardMinor };
  const sadadOrders = orders.filter((order) => order.paymentMethod === 'sadad' || order.paymentMethod === 'sadad_app');
  bag.sadad = {
    count: sadadOrders.length,
    amountMinor: allocated.sadadPosMinor + allocated.sadadMinor,
  };
  bag.pay_at_pickup = { count: allocated.payAtPickupCount, amountMinor: allocated.payAtPickupMinor };
  return bag;
}

function paymentLines(bag: PaymentBag, includePickup: boolean): ReportPaymentLine[] {
  const keys: ReportPaymentKey[] = includePickup
    ? ['cash', 'card', 'sadad', 'pay_at_pickup']
    : ['cash', 'card', 'sadad'];
  return keys.map((key) => ({ key, ...PAYMENT_META[key], ...bag[key] }));
}

function recordedMinor(bag: PaymentBag): number {
  return bag.cash.amountMinor + bag.card.amountMinor + bag.sadad.amountMinor + bag.pay_at_pickup.amountMinor;
}

function isRealDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day;
}

function addCalendarDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function monthBounds(month: string): { from: string; to: string } {
  if (!MONTH.test(month)) throw new OrderError('INVALID', 400);
  const [year, monthNum] = month.split('-').map(Number);
  if (monthNum < 1 || monthNum > 12) throw new OrderError('INVALID', 400);
  const from = `${month}-01`;
  if (!isRealDate(from)) throw new OrderError('INVALID', 400);
  const next = monthNum === 12 ? `${year + 1}-01-01` : `${year}-${String(monthNum + 1).padStart(2, '0')}-01`;
  return { from, to: addCalendarDays(next, -1) };
}

export function businessDayStartIso(date: string): string {
  return new Date(`${date}T${String(BUSINESS_DAY_CUTOFF_HOUR).padStart(2, '0')}:00:00+03:00`).toISOString();
}

export { currentBusinessMonth, previousCompletedBusinessMonth } from './sales-report-period';

export function resolveSalesPeriod(period: SalesReportPeriod, now = new Date()) {
  const bounds = period.kind === 'month'
    ? monthBounds(period.month)
    : { from: period.from, to: period.to };
  if (!isRealDate(bounds.from) || !isRealDate(bounds.to) || bounds.from > bounds.to) {
    throw new OrderError('INVALID', 400);
  }
  const startAt = businessDayStartIso(bounds.from);
  const endAt = businessDayStartIso(addCalendarDays(bounds.to, 1));
  if (Date.parse(startAt) > now.getTime()) throw new OrderError('INVALID', 400);
  const provisional = Date.parse(endAt) > now.getTime();
  const dataEndAt = provisional ? now.toISOString() : endAt;
  const dates: string[] = [];
  for (let date = bounds.from; date <= bounds.to; date = addCalendarDays(date, 1)) dates.push(date);
  return { from: bounds.from, to: bounds.to, startAt, endAt, dataEndAt, provisional, dates };
}

function branchSql(scope: BranchScope, alias = ''): { sql: string; args: string[] } {
  const col = alias ? `${alias}.branch_id` : 'branch_id';
  if (scope.kind === 'branch') return { sql: `${col}=?`, args: [scope.branchId] };
  if (scope.kind === 'none') return { sql: `${col} IS NULL AND ${col} IS NOT NULL`, args: [] };
  return { sql: `${col} IS NOT NULL`, args: [] };
}

function kitchenSql(alias = ''): string {
  const p = alias ? `${alias}.` : '';
  return `((COALESCE(${p}order_surface, 'pickup') = 'pickup' AND (${p}payment_method='pay_at_pickup' OR ${p}paid_at IS NOT NULL)) OR (${p}order_surface = 'staff'))`;
}

async function readMarker(): Promise<boolean> {
  try {
    const row = (await db.execute('SELECT environment FROM env_marker WHERE id = 1')).rows[0];
    return String(row?.environment ?? '') !== 'production';
  } catch {
    return true;
  }
}

function chunkRanges(startIso: string, endIso: string): { start: string; end: string }[] {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!(end > start)) return [];
  const ranges: { start: string; end: string }[] = [];
  for (let cursor = start; cursor < end; cursor += CHUNK_MS) {
    ranges.push({
      start: new Date(cursor).toISOString(),
      end: new Date(Math.min(cursor + CHUNK_MS, end)).toISOString(),
    });
  }
  return ranges;
}

function asCounted(row: DbRow): CountedOrder {
  return {
    id: String(row.id),
    orderNumber: row.order_number == null ? null : Number(row.order_number),
    branchId: String(row.branch_id) as BranchId,
    paymentMethod: String(row.payment_method),
    totalMinor: Number(row.total_minor),
    paidAt: String(row.paid_at),
    snapshot: String(row.snapshot ?? '{}'),
    businessDate: qatarBusinessDate(String(row.paid_at)),
  };
}

function replayMoney(order: CountedOrder, edits: ResolvedEdit[]) {
  const snapshot = JSON.parse(order.snapshot) as {
    lines?: Parameters<typeof linesFromSnapshot>[0];
    coupon?: { discountMinor?: number };
  };
  const projection = applyEdits(linesFromSnapshot(snapshot.lines ?? []), edits);
  let fullPrice = 0;
  let complimentaryMinor = 0;
  for (const line of projection.lines) {
    if (line.voided) continue;
    const gross = line.unitMinor * line.quantity;
    fullPrice += gross;
    if (line.compliment) complimentaryMinor += gross;
  }
  const itemDiscountMinor = projection.discounts
    .filter((line) => line.scope === 'line')
    .reduce((sum, line) => sum + line.amountMinor, 0);
  const orderDiscountMinor = projection.discounts
    .filter((line) => line.scope === 'order')
    .reduce((sum, line) => sum + line.amountMinor, 0);
  const couponMinor = Number.isSafeInteger(snapshot.coupon?.discountMinor) ? Number(snapshot.coupon?.discountMinor) : 0;
  const netSalesMinor = fullPrice - itemDiscountMinor;
  const discountMinor = orderDiscountMinor + couponMinor;
  const replayedTotalMinor = netSalesMinor - discountMinor;
  return {
    itemDiscountMinor,
    complimentaryMinor,
    netSalesMinor,
    orderDiscountMinor,
    couponMinor,
    discountMinor,
    replayedTotalMinor,
  };
}

function tendersFor(order: CountedOrder, stored: ShiftTenderFact[]): ShiftTenderFact[] {
  if (order.paymentMethod === 'sadad_app' && stored.length === 0 && order.totalMinor > 0) return stored;
  return stored;
}

function orderRecordedMinor(order: CountedOrder, tenders: readonly ShiftTenderFact[]): number {
  if (order.paymentMethod === 'cash' || order.paymentMethod === 'card' || order.paymentMethod === 'split') {
    return tenders.filter((line) => line.orderId === order.id).reduce((sum, line) => sum + line.amountMinor, 0);
  }
  if (order.paymentMethod === 'sadad' || order.paymentMethod === 'sadad_app' || order.paymentMethod === 'pay_at_pickup') {
    return order.totalMinor;
  }
  return 0;
}

type Loaded = {
  orders: CountedOrder[];
  tenders: ShiftTenderFact[];
  edits: Map<string, ResolvedEdit[]>;
  adjustments: { orderId: string; amountMinor: number; settledAt: string | null; createdAt: string }[];
};

async function loadCounted(scope: BranchScope, startAt: string, dataEndAt: string, inclusiveEnd: boolean): Promise<Loaded> {
  const branch = branchSql(scope, 'o');
  const orders: CountedOrder[] = [];
  const tenders: ShiftTenderFact[] = [];
  const edits = new Map<string, ResolvedEdit[]>();
  const adjustments: Loaded['adjustments'] = [];
  for (const range of chunkRanges(startAt, dataEndAt === startAt ? startAt : dataEndAt)) {
    const endCmp = inclusiveEnd && range.end === dataEndAt ? '<=' : '<';
    const args = [...branch.args, range.start, range.end];
    const [orderRows, tenderRows, editRows, adjustmentRows] = await db.batch([
      {
        sql: `SELECT o.id, o.order_number, o.branch_id, o.payment_method, o.total_minor, o.paid_at, o.snapshot
          FROM orders o
          WHERE ${kitchenSql('o')} AND ${branch.sql} AND o.voided_at IS NULL AND o.status NOT IN ('cancelled', 'refunded')
            AND o.paid_at IS NOT NULL AND o.paid_at >= ? AND o.paid_at ${endCmp} ?
            AND o.payment_method <> 'mock'
          ORDER BY o.paid_at ASC, o.id ASC`,
        args,
      },
      {
        sql: `SELECT t.order_id, t.kind, t.amount_minor
          FROM order_tenders t
          JOIN orders o ON o.id = t.order_id
          WHERE ${kitchenSql('o')} AND ${branch.sql} AND o.voided_at IS NULL AND o.status NOT IN ('cancelled', 'refunded')
            AND o.paid_at IS NOT NULL AND o.paid_at >= ? AND o.paid_at ${endCmp} ?
            AND o.payment_method <> 'mock'`,
        args,
      },
      {
        sql: `SELECT e.order_id, e.payload
          FROM order_edits e
          JOIN orders o ON o.id = e.order_id
          WHERE ${kitchenSql('o')} AND ${branch.sql} AND o.voided_at IS NULL AND o.status NOT IN ('cancelled', 'refunded')
            AND o.paid_at IS NOT NULL AND o.paid_at >= ? AND o.paid_at ${endCmp} ?
            AND o.payment_method <> 'mock'
          ORDER BY e.created_at, e.id`,
        args,
      },
      {
        sql: `SELECT a.order_id, a.amount_minor, a.settled_at, a.created_at
          FROM order_adjustments a
          JOIN orders o ON o.id = a.order_id
          WHERE ${kitchenSql('o')} AND ${branch.sql} AND o.voided_at IS NULL AND o.status NOT IN ('cancelled', 'refunded')
            AND o.paid_at IS NOT NULL AND o.paid_at >= ? AND o.paid_at ${endCmp} ?
            AND o.payment_method <> 'mock'`,
        args,
      },
    ], 'read');
    for (const row of orderRows.rows) orders.push(asCounted(row));
    for (const row of tenderRows.rows) {
      tenders.push({
        orderId: String(row.order_id),
        kind: String(row.kind) === 'card' ? 'card' : 'cash',
        amountMinor: Number(row.amount_minor),
      });
    }
    for (const row of editRows.rows) {
      const id = String(row.order_id);
      edits.set(id, [...(edits.get(id) ?? []), JSON.parse(String(row.payload)) as ResolvedEdit]);
    }
    for (const row of adjustmentRows.rows) {
      adjustments.push({
        orderId: String(row.order_id),
        amountMinor: Number(row.amount_minor),
        settledAt: row.settled_at == null ? null : String(row.settled_at),
        createdAt: String(row.created_at),
      });
    }
  }
  return { orders, tenders, edits, adjustments };
}

function emptyDay(date: string, includePickup: boolean): SalesReportDay {
  return {
    date,
    salesCount: 0,
    complimentaryCount: 0,
    itemDiscountMinor: 0,
    complimentaryMinor: 0,
    netSalesMinor: 0,
    orderDiscountMinor: 0,
    couponMinor: 0,
    discountMinor: 0,
    finalSalesMinor: 0,
    payments: paymentLines(emptyBag(), includePickup),
    recordedPaymentsMinor: 0,
    voidCount: 0,
    voidMinor: 0,
    refundCount: 0,
    refundMinor: 0,
  };
}

function inWindow(paidAt: string, openedAt: string, closedAt: string | null, nowIso: string): boolean {
  const end = closedAt ?? nowIso;
  return paidAt >= openedAt && paidAt <= end;
}

export async function getSalesReport(
  input: { scope: BranchScope; branch?: BranchId; period: SalesReportPeriod },
  now = new Date(),
): Promise<SalesReport> {
  await initOrders();
  const selected = operationScope(input.scope, input.branch);
  const period = resolveSalesPeriod(input.period, now);
  const testEnvironment = await readMarker();
  const loaded = await loadCounted(selected, period.startAt, period.dataEndAt, period.provisional);
  const tendersByOrder = new Map<string, ShiftTenderFact[]>();
  for (const tender of loaded.tenders) {
    tendersByOrder.set(tender.orderId, [...(tendersByOrder.get(tender.orderId) ?? []), tender]);
  }

  const includePickupProbe = loaded.orders.some((order) => order.paymentMethod === 'pay_at_pickup');
  const days = new Map(period.dates.map((date) => [date, emptyDay(date, includePickupProbe)]));
  const dayBags = new Map(period.dates.map((date) => [date, emptyBag()]));
  const branchBags = new Map<string, { salesCount: number; finalSalesMinor: number; bag: PaymentBag }>();
  const branchDayBags = new Map<string, { day: SalesReportDay; bag: PaymentBag }>();
  const totalsBag = emptyBag();
  const warnings: SalesReportWarning[] = [];
  const unexplainedBridge: SalesReportBridgeGap[] = [];
  let salesCount = 0;
  let complimentaryCount = 0;
  let itemDiscountMinor = 0;
  let complimentaryMinor = 0;
  let netSalesMinor = 0;
  let orderDiscountMinor = 0;
  let couponMinor = 0;
  let discountMinor = 0;
  let finalSalesMinor = 0;

  const facts: ShiftOrderFact[] = loaded.orders.map((order) => ({
    id: order.id,
    orderNumber: order.orderNumber,
    paymentMethod: order.paymentMethod,
    totalMinor: order.totalMinor,
    paidAt: order.paidAt,
    sadadReference: null,
  }));
  const allocated = allocateShiftPayments(facts, loaded.tenders);
  addBag(totalsBag, bagFromAllocation(allocated, loaded.orders));

  for (const order of loaded.orders) {
    const money = replayMoney(order, loaded.edits.get(order.id) ?? []);
    const stored = order.totalMinor;
    if (money.replayedTotalMinor !== stored) {
      warnings.push({
        orderId: order.id,
        orderNumber: order.orderNumber,
        storedTotalMinor: stored,
        replayedTotalMinor: money.replayedTotalMinor,
      });
    }
    const day = days.get(order.businessDate) ?? emptyDay(order.businessDate, includePickupProbe);
    days.set(order.businessDate, day);
    const dayBag = dayBags.get(order.businessDate) ?? emptyBag();
    dayBags.set(order.businessDate, dayBag);
    const orderFacts: ShiftOrderFact[] = [{
      id: order.id, orderNumber: order.orderNumber, paymentMethod: order.paymentMethod,
      totalMinor: order.totalMinor, paidAt: order.paidAt, sadadReference: null,
    }];
    const orderAlloc = allocateShiftPayments(orderFacts, tendersFor(order, tendersByOrder.get(order.id) ?? []));
    addBag(dayBag, bagFromAllocation(orderAlloc, [order]));

    salesCount += 1;
    day.salesCount += 1;
    if (stored === 0) {
      complimentaryCount += 1;
      day.complimentaryCount += 1;
    }
    itemDiscountMinor += money.itemDiscountMinor;
    complimentaryMinor += money.complimentaryMinor;
    netSalesMinor += money.netSalesMinor;
    orderDiscountMinor += money.orderDiscountMinor;
    couponMinor += money.couponMinor;
    discountMinor += money.discountMinor;
    finalSalesMinor += stored;
    day.itemDiscountMinor += money.itemDiscountMinor;
    day.complimentaryMinor += money.complimentaryMinor;
    day.netSalesMinor += money.netSalesMinor;
    day.orderDiscountMinor += money.orderDiscountMinor;
    day.couponMinor += money.couponMinor;
    day.discountMinor += money.discountMinor;
    day.finalSalesMinor += stored;

    const branch = branchBags.get(order.branchId) ?? { salesCount: 0, finalSalesMinor: 0, bag: emptyBag() };
    branch.salesCount += 1;
    branch.finalSalesMinor += stored;
    addBag(branch.bag, bagFromAllocation(orderAlloc, [order]));
    branchBags.set(order.branchId, branch);

    const branchDayKey = `${order.branchId}:${order.businessDate}`;
    const branchDay = branchDayBags.get(branchDayKey) ?? { day: emptyDay(order.businessDate, includePickupProbe), bag: emptyBag() };
    branchDay.day.salesCount += 1;
    if (stored === 0) branchDay.day.complimentaryCount += 1;
    branchDay.day.itemDiscountMinor += money.itemDiscountMinor;
    branchDay.day.complimentaryMinor += money.complimentaryMinor;
    branchDay.day.netSalesMinor += money.netSalesMinor;
    branchDay.day.orderDiscountMinor += money.orderDiscountMinor;
    branchDay.day.couponMinor += money.couponMinor;
    branchDay.day.discountMinor += money.discountMinor;
    branchDay.day.finalSalesMinor += stored;
    addBag(branchDay.bag, bagFromAllocation(orderAlloc, [order]));
    branchDayBags.set(branchDayKey, branchDay);

    const recorded = orderRecordedMinor(order, loaded.tenders);
    const difference = recorded - stored;
    if (difference !== 0) {
      const explained = loaded.adjustments
        .filter((row) => row.orderId === order.id)
        .reduce((sum, row) => sum + row.amountMinor, 0);
      if (explained !== difference) {
        unexplainedBridge.push({
          orderId: order.id,
          orderNumber: order.orderNumber,
          recordedMinor: recorded,
          totalMinor: stored,
          differenceMinor: difference,
        });
      }
    }
  }

  const includePickup = includePickupProbe || totalsBag.pay_at_pickup.count > 0;
  for (const date of period.dates) {
    const day = days.get(date)!;
    const bag = dayBags.get(date) ?? emptyBag();
    day.payments = paymentLines(bag, includePickup);
    day.recordedPaymentsMinor = recordedMinor(bag);
  }

  const branch = branchSql(selected, 'o');
  const voidRefundArgs = [...branch.args, period.startAt, period.dataEndAt];
  const paidEnd = period.provisional ? '<=' : '<';
  const [voidRows, refundRows, unpaidRows, lateRows, mockRows, settledRows, owedRows] = await db.batch([
    {
      sql: `SELECT o.id, o.total_minor, o.voided_at, o.branch_id FROM orders o
        WHERE ${kitchenSql('o')} AND ${branch.sql} AND o.paid_at IS NOT NULL AND o.status <> 'refunded'
          AND o.voided_at IS NOT NULL AND o.voided_at >= ? AND o.voided_at ${paidEnd} ?`,
      args: voidRefundArgs,
    },
    {
      sql: `SELECT o.id, o.total_minor, COALESCE(o.refunded_at, o.updated_at) AS refunded_at_eff, o.branch_id FROM orders o
        WHERE ${kitchenSql('o')} AND ${branch.sql} AND o.paid_at IS NOT NULL AND o.status = 'refunded'
          AND COALESCE(o.refunded_at, o.updated_at) >= ? AND COALESCE(o.refunded_at, o.updated_at) ${paidEnd} ?`,
      args: voidRefundArgs,
    },
    {
      sql: `SELECT COUNT(*) AS n, COALESCE(SUM(o.total_minor), 0) AS amount FROM orders o
        WHERE ${branch.sql} AND o.voided_at IS NULL AND o.status NOT IN ('cancelled', 'refunded')
          AND o.paid_at IS NULL AND o.created_at >= ? AND o.created_at ${paidEnd} ?`,
      args: voidRefundArgs,
    },
    {
      sql: `SELECT e.order_id, MAX(e.amount_minor) AS amount_minor
        FROM payment_events e
        JOIN orders o ON o.id = e.order_id
        WHERE ${branch.sql} AND e.kind IN ('late_paid', 'voided_paid')
          AND e.recorded_at >= ? AND e.recorded_at ${paidEnd} ?
        GROUP BY e.order_id`,
      args: voidRefundArgs,
    },
    {
      sql: `SELECT COUNT(*) AS n, COALESCE(SUM(o.total_minor), 0) AS amount FROM orders o
        WHERE ${kitchenSql('o')} AND ${branch.sql} AND o.voided_at IS NULL AND o.status NOT IN ('cancelled', 'refunded')
          AND o.paid_at IS NOT NULL AND o.paid_at >= ? AND o.paid_at ${paidEnd} ?
          AND o.payment_method = 'mock'`,
      args: voidRefundArgs,
    },
    {
      sql: `SELECT COALESCE(SUM(a.amount_minor), 0) AS amount FROM order_adjustments a
        JOIN orders o ON o.id = a.order_id
        WHERE ${branch.sql} AND a.settled_at IS NOT NULL AND a.settled_at >= ? AND a.settled_at ${paidEnd} ?`,
      args: voidRefundArgs,
    },
    {
      sql: `SELECT COALESCE(SUM(a.amount_minor), 0) AS amount FROM order_adjustments a
        JOIN orders o ON o.id = a.order_id
        WHERE ${kitchenSql('o')} AND ${branch.sql} AND o.voided_at IS NULL AND o.status NOT IN ('cancelled', 'refunded')
          AND a.settled_at IS NULL`,
      args: branch.args,
    },
  ], 'read');

  let voidCount = 0;
  let voidMinor = 0;
  for (const row of voidRows.rows) {
    voidCount += 1;
    voidMinor += Number(row.total_minor);
    const date = qatarBusinessDate(String(row.voided_at));
    const day = days.get(date);
    if (day) {
      day.voidCount += 1;
      day.voidMinor += Number(row.total_minor);
    }
    const branchDayKey = `${String(row.branch_id)}:${date}`;
    const branchDay = branchDayBags.get(branchDayKey) ?? { day: emptyDay(date, includePickupProbe), bag: emptyBag() };
    branchDay.day.voidCount += 1;
    branchDay.day.voidMinor += Number(row.total_minor);
    branchDayBags.set(branchDayKey, branchDay);
  }
  let refundCount = 0;
  let refundMinor = 0;
  for (const row of refundRows.rows) {
    refundCount += 1;
    refundMinor += Number(row.total_minor);
    const date = qatarBusinessDate(String(row.refunded_at_eff));
    const day = days.get(date);
    if (day) {
      day.refundCount += 1;
      day.refundMinor += Number(row.total_minor);
    }
    const branchDayKey = `${String(row.branch_id)}:${date}`;
    const branchDay = branchDayBags.get(branchDayKey) ?? { day: emptyDay(date, includePickupProbe), bag: emptyBag() };
    branchDay.day.refundCount += 1;
    branchDay.day.refundMinor += Number(row.total_minor);
    branchDayBags.set(branchDayKey, branchDay);
  }

  const lateAmount = lateRows.rows.reduce((sum, row) => sum + Number(row.amount_minor ?? 0), 0);
  const recordedPaymentsMinor = recordedMinor(totalsBag);
  const paymentBridgeMinor = recordedPaymentsMinor - finalSalesMinor;

  const recon = await reconcile(selected, period, loaded, now);

  const branchIds = selected.kind === 'branch'
    ? [selected.branchId]
    : selected.kind === 'none'
      ? []
      : BRANCHES.map((item) => item.slug);

  return {
    generatedAt: now.toISOString(),
    testEnvironment,
    provisional: period.provisional,
    period: {
      from: period.from,
      to: period.to,
      startAt: period.startAt,
      endAt: period.endAt,
      dataEndAt: period.dataEndAt,
      convention: SALES_DAY_CONVENTION,
    },
    totals: {
      salesCount,
      complimentaryCount,
      itemDiscountMinor,
      complimentaryMinor,
      netSalesMinor,
      taxRecorded: false,
      orderDiscountMinor,
      couponMinor,
      discountMinor,
      surchargeRecorded: false,
      roundOffRecorded: false,
      gratuityRecorded: false,
      finalSalesMinor,
      averagePerSaleMinor: salesCount ? Math.round(finalSalesMinor / salesCount) : 0,
      payments: paymentLines(totalsBag, includePickup),
      recordedPaymentsMinor,
      paymentBridgeMinor,
      settledAdjustmentMinor: Number(settledRows.rows[0]?.amount ?? 0),
      owedBackMinor: Number(owedRows.rows[0]?.amount ?? 0),
    },
    days: period.dates.map((date) => days.get(date)!),
    branches: branchIds.map((id) => {
      const row = branchBags.get(id) ?? { salesCount: 0, finalSalesMinor: 0, bag: emptyBag() };
      return {
        branchId: id,
        salesCount: row.salesCount,
        finalSalesMinor: row.finalSalesMinor,
        payments: paymentLines(row.bag, includePickup),
        recordedPaymentsMinor: recordedMinor(row.bag),
      };
    }),
    hours: Array.from({ length: 24 }, (_, hour) => {
      const key = String(hour).padStart(2, '0');
      const matched = loaded.orders.filter((order) => {
        const qatarHour = new Date(Date.parse(order.paidAt) + 3 * 3600000).getUTCHours();
        return String(qatarHour).padStart(2, '0') === key;
      });
      return {
        key,
        salesCount: matched.length,
        salesMinor: matched.reduce((sum, order) => sum + order.totalMinor, 0),
      };
    }),
    branchDays: branchIds.flatMap((id) => period.dates.map((date) => {
      const row = branchDayBags.get(`${id}:${date}`) ?? { day: emptyDay(date, includePickup), bag: emptyBag() };
      return {
        ...row.day,
        branchId: id,
        payments: paymentLines(row.bag, includePickup),
        recordedPaymentsMinor: recordedMinor(row.bag),
      };
    })),
    voids: {
      count: voidCount,
      amountMinor: voidMinor,
      basis: 'Paid voids counted on voided_at. An order that is both refunded and voided counts as a refund.',
    },
    refunds: {
      count: refundCount,
      amountMinor: refundMinor,
      basis: 'Full refunds counted on COALESCE(refunded_at, updated_at).',
    },
    unpaid: {
      count: Number(unpaidRows.rows[0]?.n ?? 0),
      amountMinor: Number(unpaidRows.rows[0]?.amount ?? 0),
    },
    latePayments: { count: lateRows.rows.length, amountMinor: lateAmount },
    mockExcluded: {
      count: Number(mockRows.rows[0]?.n ?? 0),
      amountMinor: Number(mockRows.rows[0]?.amount ?? 0),
    },
    warnings,
    unexplainedBridge,
    reconciliation: recon,
  };
}

async function reconcile(
  scope: BranchScope,
  period: ReturnType<typeof resolveSalesPeriod>,
  loaded: Loaded,
  now: Date,
): Promise<SalesReport['reconciliation']> {
  const branch = branchSql(scope);
  const shiftRows = (await db.execute({
    sql: `SELECT id, branch_id, status, opened_at, closed_at, business_date, summary_json
      FROM cashier_shifts
      WHERE ${branch.sql} AND (
        (business_date >= ? AND business_date <= ?)
        OR (opened_at < ? AND (closed_at IS NULL OR closed_at >= ?))
      )`,
    args: [...branch.args, period.from, period.to, period.dataEndAt, period.startAt],
  })).rows;
  const dayRows = (await db.execute({
    sql: `SELECT id FROM business_day_closes WHERE ${branch.sql} AND business_date >= ? AND business_date <= ?`,
    args: [...branch.args, period.from, period.to],
  })).rows;

  const saved = emptyBag();
  const openBag = emptyBag();
  let closedShiftCount = 0;
  let openShiftCount = 0;
  const selectedDates = new Set(period.dates);
  const windows = shiftRows.map((row) => ({
    id: String(row.id),
    branchId: String(row.branch_id),
    status: String(row.status),
    openedAt: String(row.opened_at),
    closedAt: row.closed_at == null ? null : String(row.closed_at),
    businessDate: String(row.business_date ?? qatarBusinessDate(String(row.opened_at))),
    summary: row.summary_json ? normalizeShiftSummary(JSON.parse(String(row.summary_json))) : null,
  }));

  for (const shift of windows) {
    if (shift.status === 'closed' && selectedDates.has(shift.businessDate) && shift.summary) {
      closedShiftCount += 1;
      saved.cash.amountMinor += shift.summary.cashMinor;
      saved.card.amountMinor += shift.summary.cardMinor;
      saved.sadad.amountMinor += shift.summary.sadadPosMinor + shift.summary.sadadMinor;
      saved.pay_at_pickup.amountMinor += shift.summary.payAtPickupMinor;
    }
    if (shift.status === 'open') openShiftCount += 1;
  }

  const reportBag = bagFromAllocation(
    allocateShiftPayments(
      loaded.orders.map((order) => ({
        id: order.id, orderNumber: order.orderNumber, paymentMethod: order.paymentMethod,
        totalMinor: order.totalMinor, paidAt: order.paidAt, sadadReference: null,
      })),
      loaded.tenders,
    ),
    loaded.orders,
  );

  const outside = emptyBag();
  const crossing = emptyBag();
  const afterClose = emptyBag();
  const nowIso = now.toISOString();

  const closedSelected = windows.filter((shift) => shift.status === 'closed' && selectedDates.has(shift.businessDate));
  for (const shift of closedSelected) {
    const currentOrders = await loadShiftWindowOrders(shift.branchId, shift.openedAt, shift.closedAt ?? nowIso);
    const currentBag = bagFromAllocation(
      allocateShiftPayments(currentOrders.facts, currentOrders.tenders),
      currentOrders.orders,
    );
    const frozen = shift.summary!;
    afterClose.cash.amountMinor += currentBag.cash.amountMinor - frozen.cashMinor;
    afterClose.card.amountMinor += currentBag.card.amountMinor - frozen.cardMinor;
    afterClose.sadad.amountMinor += currentBag.sadad.amountMinor - (frozen.sadadPosMinor + frozen.sadadMinor);
    afterClose.pay_at_pickup.amountMinor += currentBag.pay_at_pickup.amountMinor - frozen.payAtPickupMinor;

    for (const order of currentOrders.orders) {
      if (!selectedDates.has(order.businessDate) || order.paidAt < period.startAt || order.paidAt >= period.dataEndAt && !(period.provisional && order.paidAt === period.dataEndAt)) {
        const one = bagFromAllocation(
          allocateShiftPayments([{
            id: order.id, orderNumber: order.orderNumber, paymentMethod: order.paymentMethod,
            totalMinor: order.totalMinor, paidAt: order.paidAt, sadadReference: null,
          }], currentOrders.tenders),
          [order],
        );
        crossing.cash.amountMinor -= one.cash.amountMinor;
        crossing.card.amountMinor -= one.card.amountMinor;
        crossing.sadad.amountMinor -= one.sadad.amountMinor;
        crossing.pay_at_pickup.amountMinor -= one.pay_at_pickup.amountMinor;
      }
    }
  }

  for (const order of loaded.orders) {
    const covering = windows.filter((shift) =>
      shift.branchId === order.branchId && inWindow(order.paidAt, shift.openedAt, shift.closedAt, nowIso),
    );
    const one = bagFromAllocation(
      allocateShiftPayments([{
        id: order.id, orderNumber: order.orderNumber, paymentMethod: order.paymentMethod,
        totalMinor: order.totalMinor, paidAt: order.paidAt, sadadReference: null,
      }], loaded.tenders),
      [order],
    );
    if (covering.length === 0) {
      addBag(outside, one);
      continue;
    }
    const open = covering.find((shift) => shift.status === 'open');
    if (open) {
      addBag(openBag, one);
      continue;
    }
    const closed = covering.find((shift) => shift.status === 'closed');
    if (closed && !selectedDates.has(closed.businessDate)) addBag(crossing, one);
  }

  const keys: ReportPaymentKey[] = ['cash', 'card', 'sadad', 'pay_at_pickup'];
  const lines = keys.map((key) => ({
    key,
    savedClosedMinor: saved[key].amountMinor,
    openShiftMinor: openBag[key].amountMinor,
    outsideShiftMinor: outside[key].amountMinor,
    crossingBoundaryMinor: crossing[key].amountMinor,
    afterCloseMinor: afterClose[key].amountMinor,
    reportMinor: reportBag[key].amountMinor,
  }));

  return {
    closedShiftCount,
    closedDayCount: dayRows.length,
    openShiftCount,
    lines,
  };
}

async function loadShiftWindowOrders(branchId: string, openedAt: string, closedAt: string) {
  const orderRows = (await db.execute({
    sql: `SELECT o.id, o.order_number, o.branch_id, o.payment_method, o.total_minor, o.paid_at, o.snapshot
      FROM orders o
      WHERE ${CMS_KITCHEN} AND o.branch_id=? AND ${NOT_VOIDED} AND ${NOT_CANCELLED}
        AND o.paid_at IS NOT NULL AND o.paid_at>=? AND o.paid_at<=?
        AND o.payment_method <> 'mock'
      ORDER BY o.paid_at ASC, o.id ASC`,
    args: [branchId, openedAt, closedAt],
  })).rows;
  const orders = orderRows.map(asCounted);
  const tenders: ShiftTenderFact[] = [];
  if (orders.length) {
    const tenderRows = (await db.execute({
      sql: `SELECT t.order_id, t.kind, t.amount_minor FROM order_tenders t
        JOIN orders o ON o.id = t.order_id
        WHERE ${kitchenSql('o')} AND o.branch_id=? AND o.voided_at IS NULL AND o.status NOT IN ('cancelled', 'refunded')
          AND o.paid_at IS NOT NULL AND o.paid_at>=? AND o.paid_at<=? AND o.payment_method <> 'mock'`,
      args: [branchId, openedAt, closedAt],
    })).rows;
    for (const row of tenderRows) {
      tenders.push({
        orderId: String(row.order_id),
        kind: String(row.kind) === 'card' ? 'card' : 'cash',
        amountMinor: Number(row.amount_minor),
      });
    }
  }
  return {
    orders,
    tenders,
    facts: orders.map((order) => ({
      id: order.id,
      orderNumber: order.orderNumber,
      paymentMethod: order.paymentMethod,
      totalMinor: order.totalMinor,
      paidAt: order.paidAt,
      sadadReference: null,
    })),
  };
}
