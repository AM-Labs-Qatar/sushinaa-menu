import { BRANCHES, type BranchId } from '@/branches/branches';
import { db } from '@/cms/db';
import type { DbRow } from '@/cms/sql';
import { initOrders } from './checkout/repository';
import { applyEdits, editReasonLabel, linesFromSnapshot, percentOff, type ResolvedEdit, type WorkingLine } from './edits';
import { formatOrderNumber } from './order-number';
import { orderShortCode } from './edits';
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
  'Each business day runs from 6:00 am to 6:00 am the next day, Qatar time.';

export const SALES_EXCLUSION_NOTE =
  'Refunded and voided orders are excluded from these sales and are listed under Voids, refunds and cancellations.';

export const VOID_NOTE =
  'Paid voids are counted on the date they were voided. An order that was both refunded and voided is counted as a refund.';

export const REFUND_NOTE = 'Full refunds are counted on the refund date.';

export const VARIANT_NOTE = 'Prices are included in item sales.';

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
  shareBps: number;
};

export type SalesReportCellKind = 'text' | 'money' | 'count' | 'share';

export type SalesReportTable = {
  id: string;
  title: string;
  titleAr: string;
  note: string | null;
  noteAr: string | null;
  columns: { label: string; labelAr: string; kind: SalesReportCellKind }[];
  rows: { values: Array<string | number>; total?: boolean; kinds?: SalesReportCellKind[] }[];
};

export type SalesReportChannel = {
  key: 'staff' | 'pickup';
  label: string;
  labelAr: string;
  salesCount: number;
  itemsSold: number;
  averageSaleMinor: number;
  discountsAndCompsMinor: number;
  netSalesMinor: number;
  shareBps: number;
};

export type SalesReportTopItem = {
  dishId: string;
  name: string;
  nameAr: string;
  quantity: number;
  netSalesMinor: number;
};

export type SalesReportDay = {
  date: string;
  salesCount: number;
  grossSalesMinor: number;
  itemDiscountMinor: number;
  complimentaryMinor: number;
  orderDiscountMinor: number;
  couponMinor: number;
  discountsAndCompsMinor: number;
  netSalesMinor: number;
  payments: ReportPaymentLine[];
  recordedPaymentsMinor: number;
  paymentAdjustmentsMinor: number;
  voidCount: number;
  voidMinor: number;
  refundCount: number;
  refundMinor: number;
};

export type SalesReportBranch = {
  branchId: BranchId;
  name: string;
  nameAr: string;
  salesCount: number;
  averageSaleMinor: number;
  grossSalesMinor: number;
  discountsAndCompsMinor: number;
  netSalesMinor: number;
  shareBps: number;
  payments: ReportPaymentLine[];
  recordedPaymentsMinor: number;
};

export type SalesReportBranchDay = SalesReportDay & { branchId: BranchId };

export type SalesReportTotals = {
  salesCount: number;
  itemsSold: number;
  grossSalesMinor: number;
  itemDiscountMinor: number;
  complimentaryMinor: number;
  orderDiscountMinor: number;
  couponMinor: number;
  discountsAndCompsMinor: number;
  legacyAdjustmentMinor: number;
  netSalesMinor: number;
  averagePerSaleMinor: number;
  payments: ReportPaymentLine[];
  recordedPaymentsMinor: number;
  paymentAdjustmentsMinor: number;
  splitOrderCount: number;
  zeroValueOrderCount: number;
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
  hours: { key: string; label: string; salesMinor: number; salesCount: number; shareBps: number }[];
  businessHours: { key: string; label: string; salesMinor: number; salesCount: number; shareBps: number }[];
  weekdays: { key: string; label: string; labelAr: string; salesMinor: number; salesCount: number; shareBps: number }[];
  busiestHour: string | null;
  busiestWeekday: string | null;
  channels: SalesReportChannel[];
  topItems: SalesReportTopItem[];
  tables: SalesReportTable[];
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
    matches: boolean;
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
  orderSurface: string | null;
  createdBy: string | null;
  paidBy: string | null;
};

type EditFact = {
  edit: ResolvedEdit;
  reason: string;
  actor: string | null;
};

type MenuDish = {
  id: string;
  name: string;
  nameAr: string;
  section: string;
  kindType: string;
};

type MenuCategory = { id: string; name: string; nameAr: string };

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

function shareBps(part: number, whole: number): number {
  if (!whole) return 0;
  return Math.round((part * 10000) / whole);
}

function paymentLines(bag: PaymentBag, includePickup: boolean): ReportPaymentLine[] {
  const keys: ReportPaymentKey[] = includePickup
    ? ['cash', 'card', 'sadad', 'pay_at_pickup']
    : ['cash', 'card', 'sadad'];
  const total = keys.reduce((sum, key) => sum + bag[key].amountMinor, 0);
  return keys.map((key) => ({ key, ...PAYMENT_META[key], ...bag[key], shareBps: shareBps(bag[key].amountMinor, total) }));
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
    orderSurface: row.order_surface == null ? null : String(row.order_surface),
    createdBy: row.created_by == null ? null : String(row.created_by),
    paidBy: row.paid_by == null ? null : String(row.paid_by),
  };
}

function allocateMinor(amount: number, weights: number[]): number[] {
  const shares = weights.map(() => 0);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (amount === 0 || total <= 0) return shares;
  const raw = weights.map((weight) => Math.floor((amount * weight) / total));
  let remainder = amount - raw.reduce((sum, value) => sum + value, 0);
  const order = weights
    .map((weight, index) => ({ index, frac: (amount * weight) % total }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);
  for (const item of order) {
    if (remainder <= 0) break;
    raw[item.index] += 1;
    remainder -= 1;
  }
  return raw;
}

type ReplayedLine = {
  line: WorkingLine;
  categoryId: string;
  categoryName: string;
  categoryNameAr: string;
  grossMinor: number;
  itemDiscountMinor: number;
  complimentaryMinor: number;
  afterItemMinor: number;
  orderShareMinor: number;
  couponShareMinor: number;
  netMinor: number;
};

type Replay = {
  grossSalesMinor: number;
  itemDiscountMinor: number;
  complimentaryMinor: number;
  orderDiscountMinor: number;
  couponMinor: number;
  itemsSold: number;
  replayedTotalMinor: number;
  couponCode: string | null;
  couponKind: 'percent' | 'amount' | null;
  lines: ReplayedLine[];
  removed: { line: WorkingLine; reason: string; actor: string | null }[];
  discountFacts: { kind: 'item' | 'comp' | 'order'; amountMinor: number; reason: string; actor: string | null; dishName: string; quantity: number }[];
};

function namedChoices(source: unknown): { id: string; name: string }[] {
  const found: { id: string; name: string }[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const row = value as { id?: unknown; name?: unknown };
    if (typeof row.id === 'string' && typeof row.name === 'string' && row.name) found.push({ id: row.id, name: row.name });
    for (const nested of Object.values(value)) {
      if (nested && typeof nested === 'object') visit(nested);
    }
  };
  visit(source);
  return found;
}

function choiceName(source: unknown, id: string): string {
  return namedChoices(source).find((item) => item.id === id)?.name ?? id;
}

function lineChoiceName(line: WorkingLine, id: string): string {
  const kindExtras = line.kind && typeof line.kind === 'object' ? (line.kind as { extras?: unknown }).extras : undefined;
  for (const source of [line.extras, line.freeDips, kindExtras, line.kind]) {
    const name = choiceName(source, id);
    if (name !== id) return name;
  }
  return id;
}

function standaloneAddon(line: WorkingLine, menu: { dishes: MenuDish[] }): boolean {
  if (line.categoryName === 'Sauces') return true;
  return menu.dishes.find((dish) => dish.id === line.dishId)?.section === 'Sauces';
}

function replayOrder(
  order: CountedOrder,
  edits: EditFact[],
  menu: { dishes: MenuDish[]; categories: MenuCategory[] },
): Replay {
  const snapshot = JSON.parse(order.snapshot) as {
    lines?: Array<Parameters<typeof linesFromSnapshot>[0][number] & { categoryId?: string }>;
    coupon?: { code?: string; kind?: string; discountMinor?: number };
  };
  const projection = applyEdits(linesFromSnapshot(snapshot.lines ?? []), edits.map((item) => item.edit));
  const original = snapshot.lines ?? [];
  let grossSalesMinor = 0;
  let itemDiscountMinor = 0;
  let complimentaryMinor = 0;
  let itemsSold = 0;
  const lines: ReplayedLine[] = [];
  const removed: Replay['removed'] = [];
  const discountFacts: Replay['discountFacts'] = [];

  const categoryOf = (line: WorkingLine, index: number) => {
    const saved = original[index];
    const savedName = line.categoryName && line.categoryName !== 'Items' ? line.categoryName : saved?.categoryName;
    if (savedName) {
      return {
        categoryId: saved?.categoryId || savedName,
        categoryName: savedName,
        categoryNameAr: line.categoryNameAr || saved?.categoryNameAr || '',
      };
    }
    const dish = menu.dishes.find((item) => item.id === line.dishId);
    const category = dish ? menu.categories.find((item) => item.id === dish.section) : undefined;
    if (category) return { categoryId: category.id, categoryName: category.name, categoryNameAr: category.nameAr };
    return { categoryId: 'other-items', categoryName: 'Other items', categoryNameAr: 'أصناف أخرى' };
  };

  projection.lines.forEach((line, index) => {
    if (line.voided) {
      const voidEdit = [...edits].reverse().find((item) => item.edit.kind === 'void' && item.edit.lineId === line.id);
      removed.push({ line, reason: voidEdit?.reason ?? 'other', actor: voidEdit?.actor ?? null });
      return;
    }
    const gross = line.unitMinor * line.quantity;
    const compliment = line.compliment;
    const itemOff = compliment || !line.discount
      ? 0
      : Math.min(gross, line.discount.mode === 'percent' ? percentOff(gross, line.discount.bp) : line.discount.amountMinor);
    const compOff = compliment ? gross : 0;
    grossSalesMinor += gross;
    itemDiscountMinor += itemOff;
    complimentaryMinor += compOff;
    itemsSold += line.quantity;
    const category = categoryOf(line, index);
    lines.push({
      line,
      ...category,
      grossMinor: gross,
      itemDiscountMinor: itemOff,
      complimentaryMinor: compOff,
      afterItemMinor: gross - itemOff - compOff,
      orderShareMinor: 0,
      couponShareMinor: 0,
      netMinor: 0,
    });
    if (itemOff > 0) {
      const fact = [...edits].reverse().find((item) => item.edit.kind === 'line_discount' && item.edit.lineId === line.id);
      discountFacts.push({ kind: 'item', amountMinor: itemOff, reason: fact?.reason ?? 'other', actor: fact?.actor ?? null, dishName: line.name, quantity: line.quantity });
    }
    if (compOff > 0) {
      const fact = [...edits].reverse().find((item) => item.edit.kind === 'compliment' && item.edit.lineId === line.id);
      discountFacts.push({ kind: 'comp', amountMinor: compOff, reason: fact?.reason ?? 'other', actor: fact?.actor ?? null, dishName: line.name, quantity: line.quantity });
    }
  });

  const orderDiscountMinor = projection.discounts
    .filter((line) => line.scope === 'order')
    .reduce((sum, line) => sum + line.amountMinor, 0);
  if (orderDiscountMinor > 0) {
    const fact = [...edits].reverse().find((item) => item.edit.kind === 'order_discount');
    discountFacts.push({ kind: 'order', amountMinor: orderDiscountMinor, reason: fact?.reason ?? 'other', actor: fact?.actor ?? null, dishName: '', quantity: 0 });
  }
  const couponMinor = Number.isSafeInteger(snapshot.coupon?.discountMinor) ? Number(snapshot.coupon?.discountMinor) : 0;
  const weights = lines.map((line) => line.afterItemMinor);
  const orderShares = allocateMinor(orderDiscountMinor, weights);
  const afterOrder = lines.map((line, index) => line.afterItemMinor - orderShares[index]);
  const couponShares = allocateMinor(couponMinor, afterOrder);
  lines.forEach((line, index) => {
    line.orderShareMinor = orderShares[index];
    line.couponShareMinor = couponShares[index];
    line.netMinor = line.afterItemMinor - orderShares[index] - couponShares[index];
  });
  const replayedTotalMinor = grossSalesMinor - itemDiscountMinor - complimentaryMinor - orderDiscountMinor - couponMinor;
  const kind = snapshot.coupon?.kind === 'percent' || snapshot.coupon?.kind === 'amount' ? snapshot.coupon.kind : null;
  return {
    grossSalesMinor,
    itemDiscountMinor,
    complimentaryMinor,
    orderDiscountMinor,
    couponMinor,
    itemsSold,
    replayedTotalMinor,
    couponCode: snapshot.coupon?.code ? String(snapshot.coupon.code) : null,
    couponKind: kind,
    lines,
    removed,
    discountFacts,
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
  edits: Map<string, EditFact[]>;
  adjustments: { orderId: string; amountMinor: number; settledAt: string | null; createdAt: string }[];
};

async function loadCounted(scope: BranchScope, startAt: string, dataEndAt: string, inclusiveEnd: boolean): Promise<Loaded> {
  const branch = branchSql(scope, 'o');
  const orders: CountedOrder[] = [];
  const tenders: ShiftTenderFact[] = [];
  const edits = new Map<string, EditFact[]>();
  const adjustments: Loaded['adjustments'] = [];
  for (const range of chunkRanges(startAt, dataEndAt === startAt ? startAt : dataEndAt)) {
    const endCmp = inclusiveEnd && range.end === dataEndAt ? '<=' : '<';
    const args = [...branch.args, range.start, range.end];
    const [orderRows, tenderRows, editRows, adjustmentRows] = await db.batch([
      {
        sql: `SELECT o.id, o.order_number, o.branch_id, o.payment_method, o.total_minor, o.paid_at, o.snapshot, o.order_surface, o.created_by, o.paid_by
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
        sql: `SELECT e.order_id, e.payload, e.reason_code, e.actor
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
      edits.set(id, [...(edits.get(id) ?? []), {
        edit: JSON.parse(String(row.payload)) as ResolvedEdit,
        reason: String(row.reason_code ?? 'other'),
        actor: row.actor == null ? null : String(row.actor),
      }]);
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
    grossSalesMinor: 0,
    itemDiscountMinor: 0,
    complimentaryMinor: 0,
    orderDiscountMinor: 0,
    couponMinor: 0,
    discountsAndCompsMinor: 0,
    netSalesMinor: 0,
    payments: paymentLines(emptyBag(), includePickup),
    recordedPaymentsMinor: 0,
    paymentAdjustmentsMinor: 0,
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
  const menu = await readReportMenu();
  const loaded = await loadCounted(selected, period.startAt, period.dataEndAt, period.provisional);
  const couponFallback = await loadCouponFallback(loaded.orders.map((order) => order.id));
  const tendersByOrder = new Map<string, ShiftTenderFact[]>();
  for (const tender of loaded.tenders) {
    tendersByOrder.set(tender.orderId, [...(tendersByOrder.get(tender.orderId) ?? []), tender]);
  }

  const includePickupProbe = loaded.orders.some((order) => order.paymentMethod === 'pay_at_pickup');
  const days = new Map(period.dates.map((date) => [date, emptyDay(date, includePickupProbe)]));
  const dayBags = new Map(period.dates.map((date) => [date, emptyBag()]));
  const branchBags = new Map<string, { salesCount: number; grossSalesMinor: number; discountsAndCompsMinor: number; netSalesMinor: number; bag: PaymentBag }>();
  const branchDayBags = new Map<string, { day: SalesReportDay; bag: PaymentBag }>();
  const totalsBag = emptyBag();
  const warnings: SalesReportWarning[] = [];
  const unexplainedBridge: SalesReportBridgeGap[] = [];
  const replays = new Map<string, Replay>();
  let salesCount = 0;
  let itemsSold = 0;
  let grossSalesMinor = 0;
  let itemDiscountMinor = 0;
  let complimentaryMinor = 0;
  let orderDiscountMinor = 0;
  let couponMinor = 0;
  let legacyAdjustmentMinor = 0;
  let netSalesMinor = 0;
  let splitOrderCount = 0;
  let zeroValueOrderCount = 0;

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
    const money = replayOrder(order, loaded.edits.get(order.id) ?? [], menu);
    if (!money.couponCode) {
      const fallback = couponFallback.get(order.id);
      if (fallback) {
        money.couponCode = fallback.code;
        money.couponKind = fallback.kind;
      }
    }
    replays.set(order.id, money);
    const stored = order.totalMinor;
    if (money.replayedTotalMinor !== stored) {
      warnings.push({
        orderId: order.id,
        orderNumber: order.orderNumber,
        storedTotalMinor: stored,
        replayedTotalMinor: money.replayedTotalMinor,
      });
      legacyAdjustmentMinor += stored - money.replayedTotalMinor;
    }
    if (order.paymentMethod === 'split') splitOrderCount += 1;
    if (stored === 0) zeroValueOrderCount += 1;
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

    const discounts = money.itemDiscountMinor + money.complimentaryMinor + money.orderDiscountMinor + money.couponMinor;
    salesCount += 1;
    itemsSold += money.itemsSold;
    day.salesCount += 1;
    grossSalesMinor += money.grossSalesMinor;
    itemDiscountMinor += money.itemDiscountMinor;
    complimentaryMinor += money.complimentaryMinor;
    orderDiscountMinor += money.orderDiscountMinor;
    couponMinor += money.couponMinor;
    netSalesMinor += stored;
    day.grossSalesMinor += money.grossSalesMinor;
    day.itemDiscountMinor += money.itemDiscountMinor;
    day.complimentaryMinor += money.complimentaryMinor;
    day.orderDiscountMinor += money.orderDiscountMinor;
    day.couponMinor += money.couponMinor;
    day.discountsAndCompsMinor += discounts;
    day.netSalesMinor += stored;

    const branch = branchBags.get(order.branchId) ?? { salesCount: 0, grossSalesMinor: 0, discountsAndCompsMinor: 0, netSalesMinor: 0, bag: emptyBag() };
    branch.salesCount += 1;
    branch.grossSalesMinor += money.grossSalesMinor;
    branch.discountsAndCompsMinor += discounts;
    branch.netSalesMinor += stored;
    addBag(branch.bag, bagFromAllocation(orderAlloc, [order]));
    branchBags.set(order.branchId, branch);

    const branchDayKey = `${order.branchId}:${order.businessDate}`;
    const branchDay = branchDayBags.get(branchDayKey) ?? { day: emptyDay(order.businessDate, includePickupProbe), bag: emptyBag() };
    branchDay.day.salesCount += 1;
    branchDay.day.grossSalesMinor += money.grossSalesMinor;
    branchDay.day.itemDiscountMinor += money.itemDiscountMinor;
    branchDay.day.complimentaryMinor += money.complimentaryMinor;
    branchDay.day.orderDiscountMinor += money.orderDiscountMinor;
    branchDay.day.couponMinor += money.couponMinor;
    branchDay.day.discountsAndCompsMinor += discounts;
    branchDay.day.netSalesMinor += stored;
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
    day.paymentAdjustmentsMinor = day.recordedPaymentsMinor - day.netSalesMinor;
  }

  const branch = branchSql(selected, 'o');
  const voidRefundArgs = [...branch.args, period.startAt, period.dataEndAt];
  const paidEnd = period.provisional ? '<=' : '<';
  const [voidRows, refundRows, unpaidRows, lateRows, mockRows, settledRows, owedRows] = await db.batch([
    {
      sql: `SELECT o.id, o.total_minor, o.voided_at, o.branch_id FROM orders o
        WHERE ${kitchenSql('o')} AND ${branch.sql} AND o.paid_at IS NOT NULL AND o.status <> 'refunded'
          AND o.payment_method <> 'mock' AND o.voided_at IS NOT NULL AND o.voided_at >= ? AND o.voided_at ${paidEnd} ?`,
      args: voidRefundArgs,
    },
    {
      sql: `SELECT o.id, o.total_minor, COALESCE(o.refunded_at, o.updated_at) AS refunded_at_eff, o.branch_id FROM orders o
        WHERE ${kitchenSql('o')} AND ${branch.sql} AND o.paid_at IS NOT NULL AND o.status = 'refunded' AND o.payment_method <> 'mock'
          AND COALESCE(o.refunded_at, o.updated_at) >= ? AND COALESCE(o.refunded_at, o.updated_at) ${paidEnd} ?`,
      args: voidRefundArgs,
    },
    {
      sql: `SELECT COUNT(*) AS n, COALESCE(SUM(o.total_minor), 0) AS amount FROM orders o
        WHERE ${branch.sql} AND o.voided_at IS NULL AND o.status NOT IN ('cancelled', 'refunded')
          AND o.payment_method <> 'mock' AND o.paid_at IS NULL AND o.created_at >= ? AND o.created_at ${paidEnd} ?`,
      args: voidRefundArgs,
    },
    {
        sql: `SELECT e.order_id, MAX(e.amount_minor) AS amount_minor
        FROM payment_events e
        JOIN orders o ON o.id = e.order_id
        WHERE ${branch.sql} AND e.kind IN ('late_paid', 'voided_paid')
          AND e.recorded_at >= ? AND e.recorded_at ${paidEnd} ?
          AND NOT (o.paid_at IS NOT NULL AND o.voided_at IS NULL AND o.status NOT IN ('cancelled', 'refunded') AND o.payment_method <> 'mock')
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
  const paymentAdjustmentsMinor = recordedPaymentsMinor - netSalesMinor;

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
      itemsSold,
      grossSalesMinor,
      itemDiscountMinor,
      complimentaryMinor,
      orderDiscountMinor,
      couponMinor,
      discountsAndCompsMinor: itemDiscountMinor + complimentaryMinor + orderDiscountMinor + couponMinor,
      legacyAdjustmentMinor,
      netSalesMinor,
      averagePerSaleMinor: salesCount ? Math.round(netSalesMinor / salesCount) : 0,
      payments: paymentLines(totalsBag, includePickup),
      recordedPaymentsMinor,
      paymentAdjustmentsMinor,
      splitOrderCount,
      zeroValueOrderCount,
      settledAdjustmentMinor: Number(settledRows.rows[0]?.amount ?? 0),
      owedBackMinor: Number(owedRows.rows[0]?.amount ?? 0),
    },
    days: period.dates.map((date) => days.get(date)!),
    branches: branchIds.map((id) => {
      const row = branchBags.get(id) ?? { salesCount: 0, grossSalesMinor: 0, discountsAndCompsMinor: 0, netSalesMinor: 0, bag: emptyBag() };
      const branch = BRANCHES.find((item) => item.slug === id);
      return {
        branchId: id,
        name: branch?.name ?? id,
        nameAr: branch?.nameAr ?? id,
        salesCount: row.salesCount,
        averageSaleMinor: row.salesCount ? Math.round(row.netSalesMinor / row.salesCount) : 0,
        grossSalesMinor: row.grossSalesMinor,
        discountsAndCompsMinor: row.discountsAndCompsMinor,
        netSalesMinor: row.netSalesMinor,
        shareBps: shareBps(row.netSalesMinor, netSalesMinor),
        payments: paymentLines(row.bag, includePickup),
        recordedPaymentsMinor: recordedMinor(row.bag),
      };
    }),
    hours: Array.from({ length: 24 }, (_, hour) => hourRow(hour, loaded.orders, netSalesMinor)),
    ...(await buildSections({
        loaded,
        replays,
        menu,
        period,
        selected,
        branchIds,
        includePickup,
        totals: {
          salesCount, itemsSold, grossSalesMinor, itemDiscountMinor, complimentaryMinor, orderDiscountMinor, couponMinor,
          discountsAndCompsMinor: itemDiscountMinor + complimentaryMinor + orderDiscountMinor + couponMinor,
          legacyAdjustmentMinor, netSalesMinor, recordedPaymentsMinor, paymentAdjustmentsMinor, splitOrderCount, zeroValueOrderCount,
        },
        days: period.dates.map((date) => days.get(date)!),
        branches: branchIds.map((id) => branchBags.get(id)),
        voidCount, voidMinor, refundCount, refundMinor,
        unpaidCount: Number(unpaidRows.rows[0]?.n ?? 0),
        unpaidMinor: Number(unpaidRows.rows[0]?.amount ?? 0),
        settledMinor: Number(settledRows.rows[0]?.amount ?? 0),
        owedMinor: Number(owedRows.rows[0]?.amount ?? 0),
        mockCount: Number(mockRows.rows[0]?.n ?? 0),
        mockMinor: Number(mockRows.rows[0]?.amount ?? 0),
        warnings,
        unexplainedBridge,
        recon,
      })),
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
      basis: VOID_NOTE,
    },
    refunds: {
      count: refundCount,
      amountMinor: refundMinor,
      basis: REFUND_NOTE,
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

  const matches = lines.every((line) =>
    line.savedClosedMinor + line.openShiftMinor + line.outsideShiftMinor + line.crossingBoundaryMinor + line.afterCloseMinor === line.reportMinor,
  );
  return {
    closedShiftCount,
    closedDayCount: dayRows.length,
    openShiftCount,
    matches,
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

const VOID_LABELS: Record<string, { en: string; ar: string }> = {
  duplicate: { en: 'Duplicate order', ar: 'طلب مكرر' },
  staff_error: { en: 'Staff error', ar: 'خطأ الموظف' },
  test_order: { en: 'Test order', ar: 'طلب تجريبي' },
  created_in_error: { en: 'Created in error', ar: 'أُنشئ بالخطأ' },
  other: { en: 'Other', ar: 'أخرى' },
  customer_request: { en: 'Customer request', ar: 'طلب العميل' },
  unavailable: { en: 'Unavailable', ar: 'غير متوفر' },
  branch_closed: { en: 'Branch closed', ar: 'الفرع مغلق' },
};

const WEEKDAYS = [
  { key: 'sun', label: 'Sunday', labelAr: 'الأحد' },
  { key: 'mon', label: 'Monday', labelAr: 'الاثنين' },
  { key: 'tue', label: 'Tuesday', labelAr: 'الثلاثاء' },
  { key: 'wed', label: 'Wednesday', labelAr: 'الأربعاء' },
  { key: 'thu', label: 'Thursday', labelAr: 'الخميس' },
  { key: 'fri', label: 'Friday', labelAr: 'الجمعة' },
  { key: 'sat', label: 'Saturday', labelAr: 'السبت' },
];

function plainReason(code: string | null | undefined): string {
  if (!code) return 'Other';
  const edit = editReasonLabel(code, 'en');
  if (edit !== code.replaceAll('_', ' ')) return edit;
  return VOID_LABELS[code]?.en ?? 'Other';
}

function paymentLabel(method: string): string {
  if (method === 'cash') return 'Cash';
  if (method === 'card') return 'Card';
  if (method === 'sadad' || method === 'sadad_app') return 'Sadad';
  if (method === 'pay_at_pickup') return 'Pay at pickup';
  if (method === 'split') return 'Split payment';
  if (method === 'mock') return 'Test payment';
  return 'Other';
}

function orderLabel(orderNumber: number | null, id: string, branchId: string, at: string): string {
  const number = orderNumber != null ? formatOrderNumber(orderNumber) : orderShortCode(id);
  const branch = BRANCHES.find((item) => item.slug === branchId)?.name ?? branchId;
  return `Order ${number}, ${branch}, ${qatarBusinessDate(at)}`;
}

function hourLabel(hour: number): string {
  const suffix = hour < 12 ? 'am' : 'pm';
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}:00 ${suffix}`;
}

function hourRow(hour: number, orders: CountedOrder[], netSalesMinor: number) {
  const key = String(hour).padStart(2, '0');
  const matched = orders.filter((order) => new Date(Date.parse(order.paidAt) + 3 * 3600000).getUTCHours() === hour);
  const salesMinor = matched.reduce((sum, order) => sum + order.totalMinor, 0);
  return { key, label: hourLabel(hour), salesCount: matched.length, salesMinor, shareBps: shareBps(salesMinor, netSalesMinor) };
}

function table(
  id: string,
  title: string,
  titleAr: string,
  columns: SalesReportTable['columns'],
  rows: SalesReportTable['rows'],
  note: string | null = null,
  noteAr: string | null = null,
): SalesReportTable {
  return { id, title, titleAr, note, noteAr, columns, rows };
}

async function readReportMenu(): Promise<{ dishes: MenuDish[]; categories: MenuCategory[] }> {
  try {
    const row = (await db.execute('SELECT content FROM menu WHERE id = 1')).rows[0];
    if (!row) return { dishes: [], categories: [] };
    const menu = JSON.parse(String(row.content)) as {
      dishes?: { id?: string; name?: string; nameAr?: string; section?: string; kind?: { type?: string } }[];
      categories?: { id?: string; name?: string; nameAr?: string }[];
    };
    return {
      dishes: (menu.dishes ?? []).map((dish) => ({
        id: String(dish.id ?? ''),
        name: String(dish.name ?? ''),
        nameAr: String(dish.nameAr ?? dish.name ?? ''),
        section: String(dish.section ?? ''),
        kindType: String(dish.kind?.type ?? ''),
      })),
      categories: (menu.categories ?? []).map((category) => ({
        id: String(category.id ?? ''),
        name: String(category.name ?? ''),
        nameAr: String(category.nameAr ?? ''),
      })),
    };
  } catch {
    return { dishes: [], categories: [] };
  }
}

async function loadCouponFallback(orderIds: string[]): Promise<Map<string, { code: string; kind: 'percent' | 'amount' }>> {
  const found = new Map<string, { code: string; kind: 'percent' | 'amount' }>();
  for (let index = 0; index < orderIds.length; index += 200) {
    const chunk = orderIds.slice(index, index + 200);
    if (!chunk.length) continue;
    const rows = (await db.execute({
      sql: `SELECT r.order_id, c.code, c.kind
        FROM coupon_redemptions r
        JOIN coupons c ON c.id = r.coupon_id
        WHERE r.state = 'redeemed' AND r.order_id IN (${chunk.map(() => '?').join(',')})`,
      args: chunk,
    })).rows;
    for (const row of rows) {
      const kind = String(row.kind) === 'percent' ? 'percent' : 'amount';
      found.set(String(row.order_id), { code: String(row.code), kind });
    }
  }
  return found;
}

type SectionInput = {
  loaded: Loaded;
  replays: Map<string, Replay>;
  menu: { dishes: MenuDish[]; categories: MenuCategory[] };
  period: ReturnType<typeof resolveSalesPeriod>;
  selected: BranchScope;
  branchIds: BranchId[];
  includePickup: boolean;
  totals: {
    salesCount: number;
    itemsSold: number;
    grossSalesMinor: number;
    itemDiscountMinor: number;
    complimentaryMinor: number;
    orderDiscountMinor: number;
    couponMinor: number;
    discountsAndCompsMinor: number;
    legacyAdjustmentMinor: number;
    netSalesMinor: number;
    recordedPaymentsMinor: number;
    paymentAdjustmentsMinor: number;
    splitOrderCount: number;
    zeroValueOrderCount: number;
  };
  days: SalesReportDay[];
  branches: Array<{ salesCount: number; grossSalesMinor: number; discountsAndCompsMinor: number; netSalesMinor: number; bag: PaymentBag } | undefined>;
  voidCount: number;
  voidMinor: number;
  refundCount: number;
  refundMinor: number;
  unpaidCount: number;
  unpaidMinor: number;
  settledMinor: number;
  owedMinor: number;
  mockCount: number;
  mockMinor: number;
  warnings: SalesReportWarning[];
  unexplainedBridge: SalesReportBridgeGap[];
  recon: SalesReport['reconciliation'];
};

async function buildSections(input: SectionInput): Promise<Pick<SalesReport, 'businessHours' | 'weekdays' | 'busiestHour' | 'busiestWeekday' | 'channels' | 'topItems' | 'tables'>> {
  const { loaded, replays, totals } = input;
  const channels = channelRows(loaded.orders, replays, totals.netSalesMinor);
  const items = itemRows(loaded.orders, replays, totals);
  const topItems = [...items]
    .sort((a, b) => b.netSalesMinor - a.netSalesMinor || a.dishId.localeCompare(b.dishId))
    .slice(0, 10)
    .map((item) => ({ dishId: item.dishId, name: item.name, nameAr: item.nameAr, quantity: item.quantity, netSalesMinor: item.netSalesMinor }));

  const businessOrder = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5];
  const businessHours = businessOrder.map((hour) => hourRow(hour, loaded.orders, totals.netSalesMinor));
  const weekdayBags = WEEKDAYS.map((day) => ({ ...day, salesCount: 0, salesMinor: 0 }));
  for (const order of loaded.orders) {
    const weekday = new Date(Date.parse(order.paidAt) + 3 * 3600000).getUTCDay();
    weekdayBags[weekday].salesCount += 1;
    weekdayBags[weekday].salesMinor += order.totalMinor;
  }
  const weekdays = weekdayBags.map((day) => ({ ...day, shareBps: shareBps(day.salesMinor, totals.netSalesMinor) }));
  const busiestHour = businessHours.filter((row) => row.salesCount > 0).sort((a, b) => b.salesMinor - a.salesMinor || a.key.localeCompare(b.key))[0]?.label ?? null;
  const busiestWeekday = weekdays.filter((row) => row.salesCount > 0).sort((a, b) => b.salesMinor - a.salesMinor || a.key.localeCompare(b.key))[0]?.label ?? null;

  const extra = await loadReviewRows(input);
  const tables: SalesReportTable[] = [];

  tables.push(table('key-figures', 'Key figures', 'الأرقام الرئيسية', [
    { label: 'Figure', labelAr: 'البند', kind: 'text' },
    { label: 'Value', labelAr: 'القيمة', kind: 'text' },
  ], [
    { values: ['Net sales', totals.netSalesMinor], kinds: ['text', 'money'] },
    { values: ['Number of sales', totals.salesCount], kinds: ['text', 'count'] },
    { values: ['Average sale', totals.salesCount ? Math.round(totals.netSalesMinor / totals.salesCount) : 0], kinds: ['text', 'money'] },
    { values: ['Items sold', totals.itemsSold], kinds: ['text', 'count'] },
    { values: ['Total discounts and comps', totals.discountsAndCompsMinor], kinds: ['text', 'money'] },
    { values: ['Refunds', input.refundMinor], kinds: ['text', 'money'] },
  ]));

  const summaryRows: SalesReportTable['rows'] = [
    { values: ['Gross sales', totals.grossSalesMinor] },
  ];
  if (totals.itemDiscountMinor) summaryRows.push({ values: ['Less item discounts', -totals.itemDiscountMinor] });
  if (totals.complimentaryMinor) summaryRows.push({ values: ['Less complimentary items', -totals.complimentaryMinor] });
  if (totals.orderDiscountMinor) summaryRows.push({ values: ['Less order discounts', -totals.orderDiscountMinor] });
  if (totals.couponMinor) summaryRows.push({ values: ['Less coupons', -totals.couponMinor] });
  summaryRows.push({ values: ['Total discounts and comps', -totals.discountsAndCompsMinor] });
  if (totals.legacyAdjustmentMinor !== 0) summaryRows.push({ values: ['Legacy order adjustments', totals.legacyAdjustmentMinor] });
  summaryRows.push({ values: ['Net sales', totals.netSalesMinor], total: true });
  tables.push(table('sales-summary', 'Sales summary', 'ملخص المبيعات', [
    { label: 'Line', labelAr: 'البند', kind: 'text' },
    { label: 'Amount (QAR)', labelAr: 'المبلغ (ر.ق)', kind: 'money' },
  ], summaryRows, SALES_EXCLUSION_NOTE, 'الطلبات المستردة والملغاة بعد الدفع غير مدرجة في هذه المبيعات.'));

  const paymentRows: SalesReportTable['rows'] = paymentLines(sumBags(input), input.includePickup).map((line) => ({
    values: [line.label, line.count, line.amountMinor, line.shareBps],
  }));
  paymentRows.push({
    values: ['Total', paymentRows.reduce((sum, row) => sum + Number(row.values[1]), 0), totals.recordedPaymentsMinor, totals.recordedPaymentsMinor ? 10000 : 0],
    total: true,
  });
  const paymentNotes = [
    totals.splitOrderCount ? `${totals.splitOrderCount} split-payment ${totals.splitOrderCount === 1 ? 'order' : 'orders'}.` : '',
    totals.zeroValueOrderCount ? `${totals.zeroValueOrderCount} zero-value ${totals.zeroValueOrderCount === 1 ? 'order' : 'orders'}.` : '',
  ].filter(Boolean);
  const paymentNotesAr = [
    totals.splitOrderCount ? `${totals.splitOrderCount} طلب بدفع مقسّم.` : '',
    totals.zeroValueOrderCount ? `${totals.zeroValueOrderCount} طلب بقيمة صفر.` : '',
  ].filter(Boolean);
  tables.push(table('payments', 'Payments', 'المدفوعات', [
    { label: 'Payment method', labelAr: 'طريقة الدفع', kind: 'text' },
    { label: 'Number of payments', labelAr: 'عدد المدفوعات', kind: 'count' },
    { label: 'Amount (QAR)', labelAr: 'المبلغ (ر.ق)', kind: 'money' },
    { label: 'Share of payments', labelAr: 'حصة المدفوعات', kind: 'share' },
  ], paymentRows, paymentNotes.length ? paymentNotes.join(' ') : null, paymentNotesAr.length ? paymentNotesAr.join(' ') : null));

  if (totals.paymentAdjustmentsMinor !== 0) {
    tables.push(table('payment-reconciliation', 'Payment reconciliation', 'تسوية المدفوعات', [
      { label: 'Line', labelAr: 'البند', kind: 'text' },
      { label: 'Amount (QAR)', labelAr: 'المبلغ (ر.ق)', kind: 'money' },
    ], [
      { values: ['Total payments recorded', totals.recordedPaymentsMinor] },
      { values: ['Adjustments after payment', totals.netSalesMinor - totals.recordedPaymentsMinor] },
      { values: ['Net sales', totals.netSalesMinor], total: true },
    ], 'Adjustments after payment are the signed amount that connects recorded payments to net sales.', 'تسويات ما بعد الدفع هي المبلغ الذي يربط المدفوعات المسجلة بصافي المبيعات.'));
  }

  pushDiscountTables(tables, loaded.orders, replays, totals);
  if (input.selected.kind !== 'branch') pushBranchTable(tables, input);
  pushChannelTable(tables, channels);
  pushCategoryAndItems(tables, loaded.orders, replays, totals);
  pushVariants(tables, loaded.orders, replays, input.menu);
  pushStaff(tables, loaded, replays);
  pushDaily(tables, input.days, input.includePickup);
  pushHours(tables, businessHours, weekdays, busiestHour, busiestWeekday);
  pushExceptions(tables, extra, input);
  pushReview(tables, extra, input);
  pushCash(tables, extra, input);

  if (input.warnings.length || input.unexplainedBridge.length) {
    const rows = [
      ...input.warnings.map((warning) => ({
        values: [
          warning.orderNumber != null ? `Order ${formatOrderNumber(warning.orderNumber)}` : 'Order',
          warning.storedTotalMinor,
          warning.replayedTotalMinor,
        ] as Array<string | number>,
      })),
      ...input.unexplainedBridge.map((gap) => ({
        values: [
          gap.orderNumber != null ? `Order ${formatOrderNumber(gap.orderNumber)}` : 'Order',
          gap.recordedMinor,
          gap.totalMinor,
        ] as Array<string | number>,
      })),
    ];
    tables.push(table('warnings', 'Data warnings', 'تنبيهات البيانات', [
      { label: 'Order', labelAr: 'الطلب', kind: 'text' },
      { label: 'Stored or recorded (QAR)', labelAr: 'المسجل (ر.ق)', kind: 'money' },
      { label: 'Replayed or current (QAR)', labelAr: 'الحالي (ر.ق)', kind: 'money' },
    ], rows));
  }

  return { businessHours, weekdays, busiestHour, busiestWeekday, channels, topItems, tables };
}

function sumBags(input: SectionInput): PaymentBag {
  const bag = emptyBag();
  for (const order of input.loaded.orders) {
    const facts: ShiftOrderFact[] = [{
      id: order.id, orderNumber: order.orderNumber, paymentMethod: order.paymentMethod,
      totalMinor: order.totalMinor, paidAt: order.paidAt, sadadReference: null,
    }];
    addBag(bag, bagFromAllocation(allocateShiftPayments(facts, input.loaded.tenders.filter((line) => line.orderId === order.id)), [order]));
  }
  return bag;
}

function channelKey(order: CountedOrder): 'staff' | 'pickup' {
  return order.orderSurface === 'staff' ? 'staff' : 'pickup';
}

function channelRows(orders: CountedOrder[], replays: Map<string, Replay>, netSalesMinor: number): SalesReportChannel[] {
  const bags = {
    staff: { salesCount: 0, itemsSold: 0, discountsAndCompsMinor: 0, netSalesMinor: 0 },
    pickup: { salesCount: 0, itemsSold: 0, discountsAndCompsMinor: 0, netSalesMinor: 0 },
  };
  for (const order of orders) {
    const replay = replays.get(order.id);
    const bag = bags[channelKey(order)];
    bag.salesCount += 1;
    bag.itemsSold += replay?.itemsSold ?? 0;
    bag.discountsAndCompsMinor += (replay?.itemDiscountMinor ?? 0) + (replay?.complimentaryMinor ?? 0) + (replay?.orderDiscountMinor ?? 0) + (replay?.couponMinor ?? 0);
    bag.netSalesMinor += order.totalMinor;
  }
  return ([
    ['staff', 'Staff orders', 'طلبات الموظفين'],
    ['pickup', 'Website car pickup', 'استلام السيارة من الموقع'],
  ] as const).map(([key, label, labelAr]) => ({
    key,
    label,
    labelAr,
    salesCount: bags[key].salesCount,
    itemsSold: bags[key].itemsSold,
    averageSaleMinor: bags[key].salesCount ? Math.round(bags[key].netSalesMinor / bags[key].salesCount) : 0,
    discountsAndCompsMinor: bags[key].discountsAndCompsMinor,
    netSalesMinor: bags[key].netSalesMinor,
    shareBps: shareBps(bags[key].netSalesMinor, netSalesMinor),
  }));
}

type ItemAgg = {
  dishId: string;
  name: string;
  nameAr: string;
  categoryName: string;
  quantity: number;
  complimentaryQuantity: number;
  grossSalesMinor: number;
  discountsAndCompsMinor: number;
  netSalesMinor: number;
};

function itemRows(orders: CountedOrder[], replays: Map<string, Replay>, totals: SectionInput['totals']): ItemAgg[] {
  const items = new Map<string, ItemAgg>();
  for (const order of orders) {
    const replay = replays.get(order.id);
    if (!replay) continue;
    for (const line of replay.lines) {
      const key = line.line.dishId || line.line.name;
      const row = items.get(key) ?? {
        dishId: key, name: line.line.name, nameAr: line.line.nameAr, categoryName: line.categoryName,
        quantity: 0, complimentaryQuantity: 0, grossSalesMinor: 0, discountsAndCompsMinor: 0, netSalesMinor: 0,
      };
      row.quantity += line.line.quantity;
      if (line.line.compliment) row.complimentaryQuantity += line.line.quantity;
      row.grossSalesMinor += line.grossMinor;
      row.discountsAndCompsMinor += line.itemDiscountMinor + line.complimentaryMinor + line.orderShareMinor + line.couponShareMinor;
      row.netSalesMinor += line.netMinor;
      items.set(key, row);
    }
  }
  const rows = [...items.values()].sort((a, b) => a.categoryName.localeCompare(b.categoryName) || a.name.localeCompare(b.name));
  if (totals.legacyAdjustmentMinor !== 0) {
    rows.push({
      dishId: 'legacy-order-adjustments',
      name: 'Legacy order adjustments',
      nameAr: 'تسويات الطلبات القديمة',
      categoryName: 'Legacy order adjustments',
      quantity: 0,
      complimentaryQuantity: 0,
      grossSalesMinor: 0,
      discountsAndCompsMinor: 0,
      netSalesMinor: totals.legacyAdjustmentMinor,
    });
  }
  return rows;
}

function pushDiscountTables(tables: SalesReportTable[], orders: CountedOrder[], replays: Map<string, Replay>, totals: SectionInput['totals']) {
  const coupons = new Map<string, { kind: string; orders: number; discountMinor: number; netSalesMinor: number }>();
  const comps = new Map<string, { quantity: number; valueMinor: number }>();
  const reasons = new Map<string, number>();
  const staff = new Map<string, number>();
  for (const order of orders) {
    const replay = replays.get(order.id);
    if (!replay) continue;
    if (replay.couponMinor > 0) {
      const code = replay.couponCode || 'Coupon';
      const row = coupons.get(code) ?? { kind: replay.couponKind === 'percent' ? 'Percentage' : 'Fixed amount', orders: 0, discountMinor: 0, netSalesMinor: 0 };
      row.orders += 1;
      row.discountMinor += replay.couponMinor;
      row.netSalesMinor += order.totalMinor;
      coupons.set(code, row);
    }
    for (const fact of replay.discountFacts) {
      if (fact.kind === 'comp') {
        const row = comps.get(fact.dishName) ?? { quantity: 0, valueMinor: 0 };
        row.quantity += fact.quantity;
        row.valueMinor += fact.amountMinor;
        comps.set(fact.dishName, row);
      }
      const reason = plainReason(fact.reason);
      reasons.set(reason, (reasons.get(reason) ?? 0) + fact.amountMinor);
      const actor = fact.actor || 'Earlier orders without a staff name';
      staff.set(actor, (staff.get(actor) ?? 0) + fact.amountMinor);
    }
  }
  if (coupons.size) {
    const rows: SalesReportTable['rows'] = [...coupons.entries()].map(([code, row]) => ({ values: [code, row.kind, row.orders, row.discountMinor, row.netSalesMinor] }));
    rows.push({ values: ['Total', '', rows.reduce((sum, row) => sum + Number(row.values[2]), 0), totals.couponMinor, rows.reduce((sum, row) => sum + Number(row.values[4]), 0)], total: true });
    tables.push(table('coupons', 'Coupons by code', 'القسائم حسب الرمز', [
      { label: 'Coupon code', labelAr: 'رمز القسيمة', kind: 'text' },
      { label: 'Type', labelAr: 'النوع', kind: 'text' },
      { label: 'Number of orders', labelAr: 'عدد الطلبات', kind: 'count' },
      { label: 'Discount (QAR)', labelAr: 'الخصم (ر.ق)', kind: 'money' },
      { label: 'Net sales (QAR)', labelAr: 'صافي المبيعات (ر.ق)', kind: 'money' },
    ], rows));
  }
  if (comps.size) {
    const rows: SalesReportTable['rows'] = [...comps.entries()].map(([name, row]) => ({ values: [name, row.quantity, row.valueMinor] }));
    rows.push({ values: ['Total', rows.reduce((sum, row) => sum + Number(row.values[1]), 0), totals.complimentaryMinor], total: true });
    tables.push(table('comps', 'Complimentary items by dish', 'الأصناف المجانية حسب الطبق', [
      { label: 'Dish', labelAr: 'الطبق', kind: 'text' },
      { label: 'Quantity', labelAr: 'الكمية', kind: 'count' },
      { label: 'Value given (QAR)', labelAr: 'القيمة (ر.ق)', kind: 'money' },
    ], rows));
  }
  const discountTotal = totals.itemDiscountMinor + totals.complimentaryMinor + totals.orderDiscountMinor;
  const attributed = [...reasons.values()].reduce((sum, amount) => sum + amount, 0);
  if (discountTotal && attributed !== discountTotal) {
    reasons.set('Other', (reasons.get('Other') ?? 0) + (discountTotal - attributed));
    staff.set('Earlier orders without a staff name', (staff.get('Earlier orders without a staff name') ?? 0) + (discountTotal - attributed));
  }
  if (reasons.size) {
    const rows: SalesReportTable['rows'] = [...reasons.entries()].map(([reason, amount]) => ({ values: [reason, amount] }));
    rows.push({ values: ['Total', discountTotal], total: true });
    tables.push(table('discount-reasons', 'Discounts and comps by reason', 'الخصومات والمجاملات حسب السبب', [
      { label: 'Reason', labelAr: 'السبب', kind: 'text' },
      { label: 'Amount (QAR)', labelAr: 'المبلغ (ر.ق)', kind: 'money' },
    ], rows));
  }
  if (staff.size) {
    const rows: SalesReportTable['rows'] = [...staff.entries()].map(([name, amount]) => ({ values: [name, amount] }));
    rows.push({ values: ['Total', discountTotal], total: true });
    tables.push(table('discount-staff', 'Discounts and comps by staff', 'الخصومات والمجاملات حسب الموظف', [
      { label: 'Staff member', labelAr: 'الموظف', kind: 'text' },
      { label: 'Amount (QAR)', labelAr: 'المبلغ (ر.ق)', kind: 'money' },
    ], rows));
  }
}

function pushBranchTable(tables: SalesReportTable[], input: SectionInput) {
  const rows: SalesReportTable['rows'] = input.branchIds.map((id, index) => {
    const row = input.branches[index] ?? { salesCount: 0, grossSalesMinor: 0, discountsAndCompsMinor: 0, netSalesMinor: 0, bag: emptyBag() };
    const branch = BRANCHES.find((item) => item.slug === id);
    return {
      values: [
        branch?.name ?? id,
        row.salesCount,
        row.salesCount ? Math.round(row.netSalesMinor / row.salesCount) : 0,
        row.grossSalesMinor,
        row.discountsAndCompsMinor,
        row.netSalesMinor,
        shareBps(row.netSalesMinor, input.totals.netSalesMinor),
        row.bag.cash.amountMinor,
        row.bag.card.amountMinor,
        row.bag.sadad.amountMinor,
      ] as Array<string | number>,
    };
  });
  rows.push({
    values: ['Total', input.totals.salesCount, input.totals.salesCount ? Math.round(input.totals.netSalesMinor / input.totals.salesCount) : 0, input.totals.grossSalesMinor, input.totals.discountsAndCompsMinor, input.totals.netSalesMinor, 10000, rows.reduce((sum, row) => sum + Number(row.values[7]), 0), rows.reduce((sum, row) => sum + Number(row.values[8]), 0), rows.reduce((sum, row) => sum + Number(row.values[9]), 0)],
    total: true,
  });
  tables.push(table('branches', 'Sales by branch', 'المبيعات حسب الفرع', [
    { label: 'Branch', labelAr: 'الفرع', kind: 'text' },
    { label: 'Number of sales', labelAr: 'عدد المبيعات', kind: 'count' },
    { label: 'Average sale (QAR)', labelAr: 'متوسط البيع (ر.ق)', kind: 'money' },
    { label: 'Gross sales (QAR)', labelAr: 'المبيعات الإجمالية (ر.ق)', kind: 'money' },
    { label: 'Discounts and comps (QAR)', labelAr: 'الخصومات والمجاملات (ر.ق)', kind: 'money' },
    { label: 'Net sales (QAR)', labelAr: 'صافي المبيعات (ر.ق)', kind: 'money' },
    { label: 'Share of net sales', labelAr: 'حصة صافي المبيعات', kind: 'share' },
    { label: 'Cash (QAR)', labelAr: 'نقد (ر.ق)', kind: 'money' },
    { label: 'Card (QAR)', labelAr: 'بطاقة (ر.ق)', kind: 'money' },
    { label: 'Sadad (QAR)', labelAr: 'سداد (ر.ق)', kind: 'money' },
  ], rows));
}

function pushChannelTable(tables: SalesReportTable[], channels: SalesReportChannel[]) {
  const active = channels.filter((row) => row.salesCount > 0);
  if (!active.length) return;
  const rows: SalesReportTable['rows'] = active.map((row) => ({
    values: [row.label, row.salesCount, row.itemsSold, row.averageSaleMinor, row.discountsAndCompsMinor, row.netSalesMinor, row.shareBps],
  }));
  const channelSales = active.reduce((sum, row) => sum + row.salesCount, 0);
  const channelNet = active.reduce((sum, row) => sum + row.netSalesMinor, 0);
  rows.push({
    values: ['Total', channelSales, active.reduce((sum, row) => sum + row.itemsSold, 0), channelSales ? Math.round(channelNet / channelSales) : 0, active.reduce((sum, row) => sum + row.discountsAndCompsMinor, 0), channelNet, 10000],
    total: true,
  });
  tables.push(table('channels', 'Sales by order channel', 'المبيعات حسب قناة الطلب', [
    { label: 'Order channel', labelAr: 'قناة الطلب', kind: 'text' },
    { label: 'Number of sales', labelAr: 'عدد المبيعات', kind: 'count' },
    { label: 'Items sold', labelAr: 'الأصناف المباعة', kind: 'count' },
    { label: 'Average sale (QAR)', labelAr: 'متوسط البيع (ر.ق)', kind: 'money' },
    { label: 'Discounts and comps (QAR)', labelAr: 'الخصومات والمجاملات (ر.ق)', kind: 'money' },
    { label: 'Net sales (QAR)', labelAr: 'صافي المبيعات (ر.ق)', kind: 'money' },
    { label: 'Share of net sales', labelAr: 'حصة صافي المبيعات', kind: 'share' },
  ], rows));
}

function pushCategoryAndItems(tables: SalesReportTable[], orders: CountedOrder[], replays: Map<string, Replay>, totals: SectionInput['totals']) {
  const categories = new Map<string, { name: string; items: number; gross: number; discounts: number; net: number }>();
  for (const order of orders) {
    for (const line of replays.get(order.id)?.lines ?? []) {
      const row = categories.get(line.categoryName) ?? { name: line.categoryName, items: 0, gross: 0, discounts: 0, net: 0 };
      row.items += line.line.quantity;
      row.gross += line.grossMinor;
      row.discounts += line.itemDiscountMinor + line.complimentaryMinor + line.orderShareMinor + line.couponShareMinor;
      row.net += line.netMinor;
      categories.set(line.categoryName, row);
    }
  }
  if (totals.legacyAdjustmentMinor !== 0) {
    categories.set('Legacy order adjustments', { name: 'Legacy order adjustments', items: 0, gross: 0, discounts: 0, net: totals.legacyAdjustmentMinor });
  }
  if (categories.size) {
    const rows: SalesReportTable['rows'] = [...categories.values()].map((row) => ({
      values: [row.name, row.items, row.gross, row.discounts, row.net, shareBps(row.net, totals.netSalesMinor)],
    }));
    rows.push({ values: ['Total', totals.itemsSold, totals.grossSalesMinor, totals.discountsAndCompsMinor, totals.netSalesMinor, 10000], total: true });
    tables.push(table('categories', 'Sales by category', 'المبيعات حسب الفئة', [
      { label: 'Category', labelAr: 'الفئة', kind: 'text' },
      { label: 'Items sold', labelAr: 'الأصناف المباعة', kind: 'count' },
      { label: 'Gross sales (QAR)', labelAr: 'المبيعات الإجمالية (ر.ق)', kind: 'money' },
      { label: 'Discounts and comps (QAR)', labelAr: 'الخصومات والمجاملات (ر.ق)', kind: 'money' },
      { label: 'Net sales (QAR)', labelAr: 'صافي المبيعات (ر.ق)', kind: 'money' },
      { label: 'Share of net sales', labelAr: 'حصة صافي المبيعات', kind: 'share' },
    ], rows));
  }
  const items = itemRows(orders, replays, totals);
  if (!items.length) return;
  const top = [...items].filter((item) => item.dishId !== 'legacy-order-adjustments').sort((a, b) => b.netSalesMinor - a.netSalesMinor).slice(0, 10);
  tables.push(table('top-items', 'Top 10 items', 'أفضل 10 أصناف', [
    { label: 'Item', labelAr: 'الصنف', kind: 'text' },
    { label: 'Quantity sold', labelAr: 'الكمية المباعة', kind: 'count' },
    { label: 'Net sales (QAR)', labelAr: 'صافي المبيعات (ر.ق)', kind: 'money' },
  ], [
    ...top.map((item) => ({ values: [item.name, item.quantity, item.netSalesMinor] })),
    { values: ['Total', top.reduce((sum, item) => sum + item.quantity, 0), top.reduce((sum, item) => sum + item.netSalesMinor, 0)], total: true },
  ]));
  const rows: SalesReportTable['rows'] = items.map((item) => ({
    values: [item.categoryName, item.name, item.quantity, item.complimentaryQuantity, item.grossSalesMinor, item.discountsAndCompsMinor, item.netSalesMinor],
  }));
  rows.push({ values: ['Total', '', totals.itemsSold, items.reduce((sum, item) => sum + item.complimentaryQuantity, 0), totals.grossSalesMinor, totals.discountsAndCompsMinor, totals.netSalesMinor], total: true });
  tables.push(table('items', 'Sales by item', 'المبيعات حسب الصنف', [
    { label: 'Category', labelAr: 'الفئة', kind: 'text' },
    { label: 'Item', labelAr: 'الصنف', kind: 'text' },
    { label: 'Quantity sold', labelAr: 'الكمية المباعة', kind: 'count' },
    { label: 'Complimentary quantity', labelAr: 'الكمية المجانية', kind: 'count' },
    { label: 'Gross sales (QAR)', labelAr: 'المبيعات الإجمالية (ر.ق)', kind: 'money' },
    { label: 'Discounts and comps (QAR)', labelAr: 'الخصومات والمجاملات (ر.ق)', kind: 'money' },
    { label: 'Net sales (QAR)', labelAr: 'صافي المبيعات (ر.ق)', kind: 'money' },
  ], rows));
}

function addCount(map: Map<string, number>, name: string, quantity: number) {
  if (!name || quantity <= 0) return;
  map.set(name, (map.get(name) ?? 0) + quantity);
}

function selectionValues(value: unknown): string[] {
  if (typeof value === 'string' && value) return [value];
  if (typeof value === 'number') return [String(value)];
  if (typeof value === 'boolean') return [value ? 'Spicy' : 'Not spicy'];
  if (Array.isArray(value)) return value.flatMap((item) => selectionValues(item));
  if (value && typeof value === 'object') {
    const row = value as { name?: unknown; id?: unknown };
    if (typeof row.name === 'string' && row.name) return [row.name];
    if (typeof row.id === 'string' && row.id) return [row.id];
  }
  return [];
}

function pushVariants(tables: SalesReportTable[], orders: CountedOrder[], replays: Map<string, Replay>, menu: SectionInput['menu']) {
  const paid = new Map<string, number>();
  const choices = new Map<string, number>();
  for (const order of orders) {
    for (const line of replays.get(order.id)?.lines ?? []) {
      const qty = line.line.quantity;
      if (standaloneAddon(line.line, menu)) addCount(paid, line.line.name, qty);
      for (const extra of line.line.selection.extras ?? []) addCount(paid, lineChoiceName(line.line, extra), qty);
      const selection = line.line.selection;
      for (const [key, value] of Object.entries(selection)) {
        if (key === 'extras') continue;
        for (const choice of selectionValues(value)) addCount(choices, key === 'spicy' || key === 'pieces' ? choice : lineChoiceName(line.line, choice), qty);
      }
      for (const dip of selectionValues(line.line.freeDips)) addCount(choices, lineChoiceName(line.line, dip), qty);
    }
  }
  const columns: SalesReportTable['columns'] = [
    { label: 'Choice', labelAr: 'الاختيار', kind: 'text' },
    { label: 'Quantity', labelAr: 'الكمية', kind: 'count' },
  ];
  if (paid.size) {
    const rows: SalesReportTable['rows'] = [...paid.entries()].map(([name, quantity]) => ({ values: [name, quantity] }));
    rows.push({ values: ['Total', rows.reduce((sum, row) => sum + Number(row.values[1]), 0)], total: true });
    tables.push(table('paid-addons', 'Paid add-ons', 'الإضافات المدفوعة', columns, rows, VARIANT_NOTE, 'الأسعار مدرجة في مبيعات الأصناف.'));
  }
  if (choices.size) {
    const rows: SalesReportTable['rows'] = [...choices.entries()].map(([name, quantity]) => ({ values: [name, quantity] }));
    rows.push({ values: ['Total', rows.reduce((sum, row) => sum + Number(row.values[1]), 0)], total: true });
    tables.push(table('choices', 'Variants, add-ons and included choices', 'الأحجام والإضافات والاختيارات', columns, rows, VARIANT_NOTE, 'الأسعار مدرجة في مبيعات الأصناف.'));
  }
}

function pushStaff(tables: SalesReportTable[], loaded: Loaded, replays: Map<string, Replay>) {
  const taken = new Map<string, { salesCount: number; netSalesMinor: number }>();
  const collected = new Map<string, { salesCount: number; cash: number; card: number; sadad: number; pickup: number }>();
  for (const order of loaded.orders) {
    if (channelKey(order) === 'staff') {
      const name = order.createdBy || 'Earlier orders without a staff name';
      const row = taken.get(name) ?? { salesCount: 0, netSalesMinor: 0 };
      row.salesCount += 1;
      row.netSalesMinor += order.totalMinor;
      taken.set(name, row);
    }
    const website = order.paymentMethod === 'sadad';
    const name = website ? 'Website payments' : (order.paidBy || 'Earlier orders without a cashier');
    const row = collected.get(name) ?? { salesCount: 0, cash: 0, card: 0, sadad: 0, pickup: 0 };
    row.salesCount += 1;
    const facts: ShiftOrderFact[] = [{ id: order.id, orderNumber: order.orderNumber, paymentMethod: order.paymentMethod, totalMinor: order.totalMinor, paidAt: order.paidAt, sadadReference: null }];
    const bag = bagFromAllocation(allocateShiftPayments(facts, loaded.tenders.filter((line) => line.orderId === order.id)), [order]);
    row.cash += bag.cash.amountMinor;
    row.card += bag.card.amountMinor;
    row.sadad += bag.sadad.amountMinor;
    row.pickup += bag.pay_at_pickup.amountMinor;
    collected.set(name, row);
    void replays;
  }
  if (taken.size) {
    const rows: SalesReportTable['rows'] = [...taken.entries()].map(([name, row]) => ({ values: [name, row.salesCount, row.netSalesMinor] }));
    rows.push({ values: ['Total', rows.reduce((sum, row) => sum + Number(row.values[1]), 0), rows.reduce((sum, row) => sum + Number(row.values[2]), 0)], total: true });
    tables.push(table('staff-orders', 'Staff who took the order', 'الموظفون الذين أخذوا الطلب', [
      { label: 'Staff member', labelAr: 'الموظف', kind: 'text' },
      { label: 'Number of sales', labelAr: 'عدد المبيعات', kind: 'count' },
      { label: 'Net sales (QAR)', labelAr: 'صافي المبيعات (ر.ق)', kind: 'money' },
    ], rows));
  }
  if (collected.size) {
    const includePickup = [...collected.values()].some((row) => row.pickup !== 0);
    const rows: SalesReportTable['rows'] = [...collected.entries()].map(([name, row]) => ({
      values: includePickup
        ? [name, row.salesCount, row.cash, row.card, row.sadad, row.pickup, row.cash + row.card + row.sadad + row.pickup]
        : [name, row.salesCount, row.cash, row.card, row.sadad, row.cash + row.card + row.sadad],
    }));
    const sumAt = (index: number) => rows.reduce((sum, row) => sum + Number(row.values[index]), 0);
    rows.push({
      values: includePickup
        ? ['Total', sumAt(1), sumAt(2), sumAt(3), sumAt(4), sumAt(5), sumAt(6)]
        : ['Total', sumAt(1), sumAt(2), sumAt(3), sumAt(4), sumAt(5)],
      total: true,
    });
    tables.push(table('cashiers', 'Payments collected by cashier', 'المدفوعات التي حصّلها أمين الصندوق', [
      { label: 'Cashier', labelAr: 'أمين الصندوق', kind: 'text' },
      { label: 'Number of sales', labelAr: 'عدد المبيعات', kind: 'count' },
      { label: 'Cash (QAR)', labelAr: 'نقد (ر.ق)', kind: 'money' },
      { label: 'Card (QAR)', labelAr: 'بطاقة (ر.ق)', kind: 'money' },
      { label: 'Sadad (QAR)', labelAr: 'سداد (ر.ق)', kind: 'money' },
      ...(includePickup ? [{ label: 'Pay at pickup (QAR)', labelAr: 'الدفع عند الاستلام (ر.ق)', kind: 'money' as const }] : []),
      { label: 'Total (QAR)', labelAr: 'الإجمالي (ر.ق)', kind: 'money' },
    ], rows));
  }
}

function pushDaily(tables: SalesReportTable[], days: SalesReportDay[], includePickup: boolean) {
  const showAdjustments = days.some((day) => day.paymentAdjustmentsMinor !== 0);
  const columns: SalesReportTable['columns'] = [
    { label: 'Business day', labelAr: 'يوم العمل', kind: 'text' },
    { label: 'Number of sales', labelAr: 'عدد المبيعات', kind: 'count' },
    { label: 'Gross sales (QAR)', labelAr: 'المبيعات الإجمالية (ر.ق)', kind: 'money' },
    { label: 'Discounts and comps (QAR)', labelAr: 'الخصومات والمجاملات (ر.ق)', kind: 'money' },
    { label: 'Net sales (QAR)', labelAr: 'صافي المبيعات (ر.ق)', kind: 'money' },
    { label: 'Cash (QAR)', labelAr: 'نقد (ر.ق)', kind: 'money' },
    { label: 'Card (QAR)', labelAr: 'بطاقة (ر.ق)', kind: 'money' },
    { label: 'Sadad (QAR)', labelAr: 'سداد (ر.ق)', kind: 'money' },
  ];
  if (includePickup) columns.push({ label: 'Pay at pickup (QAR)', labelAr: 'الدفع عند الاستلام (ر.ق)', kind: 'money' });
  if (showAdjustments) columns.push({ label: 'Payment adjustments (QAR)', labelAr: 'تسويات الدفع (ر.ق)', kind: 'money' });
  const pay = (day: SalesReportDay, key: ReportPaymentKey) => day.payments.find((line) => line.key === key)?.amountMinor ?? 0;
  const rows: SalesReportTable['rows'] = days.map((day) => {
    const values: Array<string | number> = [day.date, day.salesCount, day.grossSalesMinor, day.discountsAndCompsMinor, day.netSalesMinor, pay(day, 'cash'), pay(day, 'card'), pay(day, 'sadad')];
    if (includePickup) values.push(pay(day, 'pay_at_pickup'));
    if (showAdjustments) values.push(day.paymentAdjustmentsMinor);
    return { values };
  });
  const total: Array<string | number> = ['Total', days.reduce((sum, day) => sum + day.salesCount, 0), days.reduce((sum, day) => sum + day.grossSalesMinor, 0), days.reduce((sum, day) => sum + day.discountsAndCompsMinor, 0), days.reduce((sum, day) => sum + day.netSalesMinor, 0), days.reduce((sum, day) => sum + pay(day, 'cash'), 0), days.reduce((sum, day) => sum + pay(day, 'card'), 0), days.reduce((sum, day) => sum + pay(day, 'sadad'), 0)];
  if (includePickup) total.push(days.reduce((sum, day) => sum + pay(day, 'pay_at_pickup'), 0));
  if (showAdjustments) total.push(days.reduce((sum, day) => sum + day.paymentAdjustmentsMinor, 0));
  rows.push({ values: total, total: true });
  tables.push(table('daily', 'Daily sales', 'المبيعات اليومية', columns, rows));
}

function pushHours(
  tables: SalesReportTable[],
  hours: SalesReport['businessHours'],
  weekdays: SalesReport['weekdays'],
  busiestHour: string | null,
  busiestWeekday: string | null,
) {
  const hourRows: SalesReportTable['rows'] = hours.filter((row) => row.salesCount > 0).map((row) => ({ values: [row.label, row.salesCount, row.salesMinor, row.shareBps] }));
  if (hourRows.length) {
    hourRows.push({ values: ['Total', hourRows.reduce((sum, row) => sum + Number(row.values[1]), 0), hourRows.reduce((sum, row) => sum + Number(row.values[2]), 0), 10000], total: true });
    tables.push(table('hours', 'Sales by hour', 'المبيعات حسب الساعة', [
      { label: 'Hour', labelAr: 'الساعة', kind: 'text' },
      { label: 'Number of sales', labelAr: 'عدد المبيعات', kind: 'count' },
      { label: 'Net sales (QAR)', labelAr: 'صافي المبيعات (ر.ق)', kind: 'money' },
      { label: 'Share of net sales', labelAr: 'حصة صافي المبيعات', kind: 'share' },
    ], hourRows, busiestHour ? `Busiest hour: ${busiestHour}.` : null, null));
  }
  const dayRows: SalesReportTable['rows'] = weekdays.filter((row) => row.salesCount > 0).map((row) => ({ values: [row.label, row.salesCount, row.salesMinor, row.shareBps] }));
  if (dayRows.length) {
    dayRows.push({ values: ['Total', dayRows.reduce((sum, row) => sum + Number(row.values[1]), 0), dayRows.reduce((sum, row) => sum + Number(row.values[2]), 0), 10000], total: true });
    tables.push(table('weekdays', 'Sales by day of week', 'المبيعات حسب يوم الأسبوع', [
      { label: 'Day of week', labelAr: 'يوم الأسبوع', kind: 'text' },
      { label: 'Number of sales', labelAr: 'عدد المبيعات', kind: 'count' },
      { label: 'Net sales (QAR)', labelAr: 'صافي المبيعات (ر.ق)', kind: 'money' },
      { label: 'Share of net sales', labelAr: 'حصة صافي المبيعات', kind: 'share' },
    ], dayRows, busiestWeekday ? `Busiest day of week: ${busiestWeekday}.` : null, null));
  }
}

type ReviewRows = {
  voids: { label: string; reason: string; method: string; staff: string; amountMinor: number }[];
  refunds: { label: string; reason: string; method: string; staff: string; amountMinor: number }[];
  removed: { name: string; quantity: number; valueMinor: number; reason: string; staff: string }[];
  staffCancels: { label: string; reason: string; amountMinor: number }[];
  autoCancels: { label: string; amountMinor: number }[];
  unpaidStaff: { count: number; amountMinor: number };
  unpaidPickup: { count: number; amountMinor: number };
  corrections: { label: string; from: string; to: string }[];
  late: { label: string; amountMinor: number }[];
  cash: { branch: string; opening: number; payIn: number; payOut: number; safeDrop: number; expected: number; counted: number; overShort: number; cardOverShort: number; closed: number; open: number }[];
};

async function loadReviewRows(input: SectionInput): Promise<ReviewRows> {
  const branch = branchSql(input.selected, 'o');
  const endCmp = input.period.provisional ? '<=' : '<';
  const args = [...branch.args, input.period.startAt, input.period.dataEndAt];
  const [voidRows, refundRows, cancelRows, unpaidRows, correctionRows, lateRows, shiftRows] = await db.batch([
    {
      sql: `SELECT o.id, o.order_number, o.branch_id, o.payment_method, o.total_minor, o.voided_at, o.void_reason,
          (SELECT a.actor FROM audit a WHERE a.entity_type = 'order' AND a.entity_id = o.id AND a.action = 'order.voided' ORDER BY a.at DESC, a.id DESC LIMIT 1) AS actor
        FROM orders o
        WHERE ${kitchenSql('o')} AND ${branch.sql} AND o.paid_at IS NOT NULL AND o.status <> 'refunded'
          AND o.payment_method <> 'mock' AND o.voided_at IS NOT NULL AND o.voided_at >= ? AND o.voided_at ${endCmp} ?`,
      args,
    },
    {
      sql: `SELECT o.id, o.order_number, o.branch_id, o.payment_method, o.total_minor, COALESCE(o.refunded_at, o.updated_at) AS refunded_at,
          (SELECT a.label FROM audit a WHERE a.entity_type = 'order' AND a.entity_id = o.id AND a.action = 'order.status' AND json_extract(a.diff, '$.status.to') = 'refunded' ORDER BY a.at DESC, a.id DESC LIMIT 1) AS reason,
          (SELECT a.actor FROM audit a WHERE a.entity_type = 'order' AND a.entity_id = o.id AND a.action = 'order.status' AND json_extract(a.diff, '$.status.to') = 'refunded' ORDER BY a.at DESC, a.id DESC LIMIT 1) AS actor
        FROM orders o
        WHERE ${kitchenSql('o')} AND ${branch.sql} AND o.paid_at IS NOT NULL AND o.status = 'refunded' AND o.payment_method <> 'mock'
          AND COALESCE(o.refunded_at, o.updated_at) >= ? AND COALESCE(o.refunded_at, o.updated_at) ${endCmp} ?`,
      args,
    },
    {
      sql: `SELECT o.id, o.order_number, o.branch_id, o.total_minor, o.paid_at, COALESCE(o.closed_at, o.updated_at) AS cancelled_at,
          (SELECT a.label FROM audit a WHERE a.entity_type = 'order' AND a.entity_id = o.id AND a.action = 'order.status' AND json_extract(a.diff, '$.status.to') = 'cancelled' ORDER BY a.at DESC, a.id DESC LIMIT 1) AS reason,
          (SELECT a.actor FROM audit a WHERE a.entity_type = 'order' AND a.entity_id = o.id AND a.action = 'order.status' AND json_extract(a.diff, '$.status.to') = 'cancelled' ORDER BY a.at DESC, a.id DESC LIMIT 1) AS actor,
          (SELECT a.at FROM audit a WHERE a.entity_type = 'order' AND a.entity_id = o.id AND a.action = 'order.status' AND json_extract(a.diff, '$.status.to') = 'cancelled' ORDER BY a.at DESC, a.id DESC LIMIT 1) AS audit_at
        FROM orders o
        WHERE ${branch.sql} AND o.status = 'cancelled' AND o.voided_at IS NULL AND o.payment_method <> 'mock'`,
      args: branch.args,
    },
    {
      sql: `SELECT COALESCE(o.order_surface, 'pickup') AS surface, COUNT(*) AS n, COALESCE(SUM(o.total_minor), 0) AS amount
        FROM orders o
        WHERE ${branch.sql} AND o.voided_at IS NULL AND o.status NOT IN ('cancelled', 'refunded')
          AND o.payment_method <> 'mock' AND o.paid_at IS NULL AND o.created_at >= ? AND o.created_at ${endCmp} ?
        GROUP BY COALESCE(o.order_surface, 'pickup')`,
      args,
    },
    {
      sql: `SELECT a.entity_id, a.at, a.diff, o.order_number, o.branch_id
        FROM audit a
        JOIN orders o ON o.id = a.entity_id
        WHERE a.action = 'order.payment_method' AND a.entity_type = 'order' AND ${branch.sql}
          AND a.at >= ? AND a.at ${endCmp} ?`,
      args,
    },
    {
      sql: `SELECT o.id, o.order_number, o.branch_id, o.paid_at, o.created_at, MAX(e.amount_minor) AS amount_minor
        FROM payment_events e
        JOIN orders o ON o.id = e.order_id
        WHERE ${branch.sql} AND e.kind IN ('late_paid', 'voided_paid')
          AND e.recorded_at >= ? AND e.recorded_at ${endCmp} ?
          AND NOT (o.paid_at IS NOT NULL AND o.voided_at IS NULL AND o.status NOT IN ('cancelled', 'refunded') AND o.payment_method <> 'mock')
        GROUP BY o.id`,
      args,
    },
    {
      sql: `SELECT branch_id, status, summary_json FROM cashier_shifts
        WHERE ${branchSql(input.selected).sql} AND business_date >= ? AND business_date <= ?`,
      args: [...branchSql(input.selected).args, input.period.from, input.period.to],
    },
  ], 'read');

  const inPeriod = (at: string) => at >= input.period.startAt && (input.period.provisional ? at <= input.period.dataEndAt : at < input.period.dataEndAt);
  const removed: ReviewRows['removed'] = [];
  for (const order of input.loaded.orders) {
    for (const item of input.replays.get(order.id)?.removed ?? []) {
      removed.push({
        name: item.line.name,
        quantity: item.line.quantity,
        valueMinor: item.line.unitMinor * item.line.quantity,
        reason: plainReason(item.reason),
        staff: item.actor || 'Earlier orders without a staff name',
      });
    }
  }

  const staffCancels: ReviewRows['staffCancels'] = [];
  const autoCancels: ReviewRows['autoCancels'] = [];
  for (const row of cancelRows.rows) {
    const at = row.audit_at == null ? String(row.cancelled_at) : String(row.audit_at);
    if (!inPeriod(at)) continue;
    const label = orderLabel(row.order_number == null ? null : Number(row.order_number), String(row.id), String(row.branch_id), at);
    if (row.actor) staffCancels.push({ label, reason: plainReason(row.reason == null ? null : String(row.reason)), amountMinor: Number(row.total_minor) });
    else autoCancels.push({ label, amountMinor: Number(row.total_minor) });
  }

  const unpaidStaff = { count: 0, amountMinor: 0 };
  const unpaidPickup = { count: 0, amountMinor: 0 };
  for (const row of unpaidRows.rows) {
    const target = String(row.surface) === 'staff' ? unpaidStaff : unpaidPickup;
    target.count += Number(row.n);
    target.amountMinor += Number(row.amount);
  }

  const cashMap = new Map<string, ReviewRows['cash'][number]>();
  for (const row of shiftRows.rows) {
    const branchId = String(row.branch_id);
    const branchName = BRANCHES.find((item) => item.slug === branchId)?.name ?? branchId;
    const current = cashMap.get(branchId) ?? { branch: branchName, opening: 0, payIn: 0, payOut: 0, safeDrop: 0, expected: 0, counted: 0, overShort: 0, cardOverShort: 0, closed: 0, open: 0 };
    if (String(row.status) === 'open') current.open += 1;
    if (String(row.status) === 'closed' && row.summary_json) {
      const summary = normalizeShiftSummary(JSON.parse(String(row.summary_json)));
      current.closed += 1;
      current.opening += summary.openingFloatMinor;
      current.payIn += summary.payInMinor;
      current.payOut += summary.payOutMinor;
      current.safeDrop += summary.safeDropMinor;
      current.expected += summary.expectedCashMinor;
      current.counted += summary.countedCashMinor ?? 0;
      current.overShort += summary.overShortMinor ?? 0;
      current.cardOverShort += summary.cardOverShortMinor ?? 0;
    }
    cashMap.set(branchId, current);
  }

  return {
    voids: voidRows.rows.map((row) => ({
      label: orderLabel(row.order_number == null ? null : Number(row.order_number), String(row.id), String(row.branch_id), String(row.voided_at)),
      reason: plainReason(row.void_reason == null ? null : String(row.void_reason)),
      method: paymentLabel(String(row.payment_method)),
      staff: row.actor == null ? 'Earlier orders without a staff name' : String(row.actor),
      amountMinor: Number(row.total_minor),
    })),
    refunds: refundRows.rows.map((row) => ({
      label: orderLabel(row.order_number == null ? null : Number(row.order_number), String(row.id), String(row.branch_id), String(row.refunded_at)),
      reason: plainReason(row.reason == null ? null : String(row.reason)),
      method: paymentLabel(String(row.payment_method)),
      staff: row.actor == null ? 'Earlier orders without a staff name' : String(row.actor),
      amountMinor: Number(row.total_minor),
    })),
    removed,
    staffCancels,
    autoCancels,
    unpaidStaff,
    unpaidPickup,
    corrections: correctionRows.rows.map((row) => {
      const diff = JSON.parse(String(row.diff ?? '{}')) as { paymentMethod?: { from?: string; to?: string } };
      return {
        label: orderLabel(row.order_number == null ? null : Number(row.order_number), String(row.entity_id), String(row.branch_id), String(row.at)),
        from: paymentLabel(String(diff.paymentMethod?.from ?? '')),
        to: paymentLabel(String(diff.paymentMethod?.to ?? '')),
      };
    }),
    late: lateRows.rows.map((row) => ({
      label: orderLabel(row.order_number == null ? null : Number(row.order_number), String(row.id), String(row.branch_id), String(row.paid_at ?? row.created_at)),
      amountMinor: Number(row.amount_minor ?? 0),
    })),
    cash: [...cashMap.values()],
  };
}

function pushExceptions(tables: SalesReportTable[], extra: ReviewRows, input: SectionInput) {
  const columns: SalesReportTable['columns'] = [
    { label: 'Order', labelAr: 'الطلب', kind: 'text' },
    { label: 'Reason', labelAr: 'السبب', kind: 'text' },
    { label: 'Payment method', labelAr: 'طريقة الدفع', kind: 'text' },
    { label: 'Staff member', labelAr: 'الموظف', kind: 'text' },
    { label: 'Amount (QAR)', labelAr: 'المبلغ (ر.ق)', kind: 'money' },
  ];
  if (extra.voids.length) {
    const rows: SalesReportTable['rows'] = extra.voids.map((row) => ({ values: [row.label, row.reason, row.method, row.staff, row.amountMinor] }));
    rows.push({ values: ['Total', '', '', '', input.voidMinor], total: true });
    tables.push(table('voids', 'Paid orders voided', 'الطلبات المدفوعة الملغاة', columns, rows, VOID_NOTE, 'تُحسب الإلغاءات المدفوعة في تاريخ الإلغاء.'));
  }
  if (extra.refunds.length) {
    const rows: SalesReportTable['rows'] = extra.refunds.map((row) => ({ values: [row.label, row.reason, row.method, row.staff, row.amountMinor] }));
    rows.push({ values: ['Total', '', '', '', input.refundMinor], total: true });
    tables.push(table('refunds', 'Full refunds', 'المبالغ المستردة بالكامل', columns, rows, REFUND_NOTE, 'تُحسب المبالغ المستردة بالكامل في تاريخ الاسترداد.'));
  }
  if (extra.removed.length) {
    const rows: SalesReportTable['rows'] = extra.removed.map((row) => ({ values: [row.name, row.quantity, row.valueMinor, row.reason, row.staff] }));
    rows.push({ values: ['Total', rows.reduce((sum, row) => sum + Number(row.values[1]), 0), rows.reduce((sum, row) => sum + Number(row.values[2]), 0), '', ''], total: true });
    tables.push(table('removed', 'Items removed from counted orders', 'الأصناف المحذوفة من الطلبات المحتسبة', [
      { label: 'Item', labelAr: 'الصنف', kind: 'text' },
      { label: 'Quantity', labelAr: 'الكمية', kind: 'count' },
      { label: 'Value (QAR)', labelAr: 'القيمة (ر.ق)', kind: 'money' },
      { label: 'Reason', labelAr: 'السبب', kind: 'text' },
      { label: 'Staff member', labelAr: 'الموظف', kind: 'text' },
    ], rows));
  }
  if (extra.staffCancels.length) {
    const rows: SalesReportTable['rows'] = extra.staffCancels.map((row) => ({ values: [row.label, row.reason, row.amountMinor] }));
    rows.push({ values: ['Total', '', rows.reduce((sum, row) => sum + Number(row.values[2]), 0)], total: true });
    tables.push(table('staff-cancels', 'Orders cancelled by staff', 'الطلبات التي ألغاها الموظفون', [
      { label: 'Order', labelAr: 'الطلب', kind: 'text' },
      { label: 'Reason', labelAr: 'السبب', kind: 'text' },
      { label: 'Amount (QAR)', labelAr: 'المبلغ (ر.ق)', kind: 'money' },
    ], rows));
  }
  if (extra.autoCancels.length) {
    const rows: SalesReportTable['rows'] = extra.autoCancels.map((row) => ({ values: [row.label, row.amountMinor] }));
    rows.push({ values: ['Total', rows.reduce((sum, row) => sum + Number(row.values[1]), 0)], total: true });
    tables.push(table('auto-cancels', 'Unpaid website checkouts cancelled automatically', 'طلبات الموقع غير المدفوعة الملغاة تلقائياً', [
      { label: 'Order', labelAr: 'الطلب', kind: 'text' },
      { label: 'Amount (QAR)', labelAr: 'المبلغ (ر.ق)', kind: 'money' },
    ], rows, 'These unpaid website checkouts were cancelled automatically, for example when the customer changed the basket.', 'أُلغيت طلبات الموقع غير المدفوعة تلقائياً.'));
  }
}

function pushReview(tables: SalesReportTable[], extra: ReviewRows, input: SectionInput) {
  if (extra.unpaidStaff.count || extra.unpaidPickup.count) {
    const rows: SalesReportTable['rows'] = [];
    if (extra.unpaidStaff.count) rows.push({ values: ['Staff orders', extra.unpaidStaff.count, extra.unpaidStaff.amountMinor] });
    if (extra.unpaidPickup.count) rows.push({ values: ['Website car pickup', extra.unpaidPickup.count, extra.unpaidPickup.amountMinor] });
    rows.push({ values: ['Total', input.unpaidCount, input.unpaidMinor], total: true });
    tables.push(table('unpaid', 'Unpaid orders created in the period', 'الطلبات غير المدفوعة المنشأة في الفترة', [
      { label: 'Order channel', labelAr: 'قناة الطلب', kind: 'text' },
      { label: 'Number of orders', labelAr: 'عدد الطلبات', kind: 'count' },
      { label: 'Amount (QAR)', labelAr: 'المبلغ (ر.ق)', kind: 'money' },
    ], rows, 'Unpaid orders are excluded from sales.', 'الطلبات غير المدفوعة غير مدرجة في المبيعات.'));
  }
  if (input.settledMinor || input.owedMinor) {
    const rows: SalesReportTable['rows'] = [];
    if (input.settledMinor) rows.push({ values: ['Money returned to customers', input.settledMinor] });
    if (input.owedMinor) rows.push({ values: ['Money still owed to customers', input.owedMinor] });
    tables.push(table('adjustments', 'Money returned or still owed', 'المبالغ المعادة أو المستحقة', [
      { label: 'Line', labelAr: 'البند', kind: 'text' },
      { label: 'Amount (QAR)', labelAr: 'المبلغ (ر.ق)', kind: 'money' },
    ], rows, input.owedMinor ? 'Money still owed is the current outstanding amount.' : null, null));
  }
  if (extra.corrections.length) {
    tables.push(table('corrections', 'Payment corrections', 'تصحيحات الدفع', [
      { label: 'Order', labelAr: 'الطلب', kind: 'text' },
      { label: 'Previous method', labelAr: 'الطريقة السابقة', kind: 'text' },
      { label: 'New method', labelAr: 'الطريقة الجديدة', kind: 'text' },
    ], extra.corrections.map((row) => ({ values: [row.label, row.from, row.to] }))));
  }
  if (extra.late.length) {
    const rows: SalesReportTable['rows'] = extra.late.map((row) => ({ values: [row.label, row.amountMinor] }));
    rows.push({ values: ['Total', rows.reduce((sum, row) => sum + Number(row.values[1]), 0)], total: true });
    tables.push(table('late-sadad', 'Sadad payments needing review', 'مدفوعات سداد تحتاج مراجعة', [
      { label: 'Order', labelAr: 'الطلب', kind: 'text' },
      { label: 'Amount (QAR)', labelAr: 'المبلغ (ر.ق)', kind: 'money' },
    ], rows));
  }
  if (input.mockCount) {
    tables.push(table('mock', 'Test payments excluded', 'مدفوعات تجريبية مستبعدة', [
      { label: 'Number of orders', labelAr: 'عدد الطلبات', kind: 'count' },
      { label: 'Amount (QAR)', labelAr: 'المبلغ (ر.ق)', kind: 'money' },
    ], [{ values: [input.mockCount, input.mockMinor] }]));
  }
}

function pushCash(tables: SalesReportTable[], extra: ReviewRows, input: SectionInput) {
  if (extra.cash.length) {
    const rows: SalesReportTable['rows'] = extra.cash.map((row) => ({
      values: [row.branch, row.opening, row.payIn, row.payOut, row.safeDrop, row.expected, row.counted, row.overShort, row.cardOverShort],
    }));
    const cashTotal = (index: number) => rows.reduce((sum, row) => sum + Number(row.values[index]), 0);
    rows.push({ values: ['Total', cashTotal(1), cashTotal(2), cashTotal(3), cashTotal(4), cashTotal(5), cashTotal(6), cashTotal(7), cashTotal(8)], total: true });
    const open = extra.cash.reduce((sum, row) => sum + row.open, 0);
    tables.push(table('cash-drawer', 'Cash drawer and shift reconciliation', 'درج النقد وتسوية الورديات', [
      { label: 'Branch', labelAr: 'الفرع', kind: 'text' },
      { label: 'Opening cash (QAR)', labelAr: 'النقد الافتتاحي (ر.ق)', kind: 'money' },
      { label: 'Pay ins (QAR)', labelAr: 'الإيداعات (ر.ق)', kind: 'money' },
      { label: 'Pay outs (QAR)', labelAr: 'السحوبات (ر.ق)', kind: 'money' },
      { label: 'Safe drops (QAR)', labelAr: 'إيداع الخزنة (ر.ق)', kind: 'money' },
      { label: 'Expected cash (QAR)', labelAr: 'النقد المتوقع (ر.ق)', kind: 'money' },
      { label: 'Counted cash (QAR)', labelAr: 'النقد المعدود (ر.ق)', kind: 'money' },
      { label: 'Cash over or short (QAR)', labelAr: 'زيادة أو نقص النقد (ر.ق)', kind: 'money' },
      { label: 'Card over or short (QAR)', labelAr: 'زيادة أو نقص البطاقة (ر.ق)', kind: 'money' },
    ], rows, open ? `${open} ${open === 1 ? 'shift is' : 'shifts are'} still open. Cash counts are shown only for closed shifts.` : 'Cash counts are shown only for closed shifts.', null));
  }
  if (input.recon.matches) {
    tables.push(table('shift-match', 'Shift reconciliation', 'تسوية الورديات', [
      { label: 'Result', labelAr: 'النتيجة', kind: 'text' },
    ], [{ values: ['Shift totals match this report'] }]));
  } else {
    const labels: Record<ReportPaymentKey, string> = { cash: 'Cash', card: 'Card', sadad: 'Sadad', pay_at_pickup: 'Pay at pickup' };
    const rows: SalesReportTable['rows'] = input.recon.lines
      .filter((line) => line.key !== 'pay_at_pickup' || input.includePickup)
      .map((line) => ({
        values: [labels[line.key], line.savedClosedMinor, line.openShiftMinor, line.outsideShiftMinor, line.crossingBoundaryMinor, line.afterCloseMinor, line.reportMinor],
      }));
    tables.push(table('shift-diff', 'Shift reconciliation', 'تسوية الورديات', [
      { label: 'Payment method', labelAr: 'طريقة الدفع', kind: 'text' },
      { label: 'Closed shifts (QAR)', labelAr: 'الورديات المغلقة (ر.ق)', kind: 'money' },
      { label: 'Open shifts (QAR)', labelAr: 'الورديات المفتوحة (ر.ق)', kind: 'money' },
      { label: 'Outside shifts (QAR)', labelAr: 'خارج الورديات (ر.ق)', kind: 'money' },
      { label: 'Crossing the period (QAR)', labelAr: 'عابرة للفترة (ر.ق)', kind: 'money' },
      { label: 'After closing (QAR)', labelAr: 'بعد الإغلاق (ر.ق)', kind: 'money' },
      { label: 'This report (QAR)', labelAr: 'هذا التقرير (ر.ق)', kind: 'money' },
    ], rows, 'Closed shifts, open shifts, payments outside shifts, shifts crossing the period, and changes after closing are shown separately.', null));
  }
}
