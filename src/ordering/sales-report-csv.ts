import { configuredBranches } from '@/branches/branches';
import type { MenuData } from '@/cms/schema';
import { minorAmount } from '@/lib/money';
import { csvCell } from './order-export';
import type { SalesReport, SalesReportDay } from './sales-report';

/** Numeric CSV cells stay numbers, including negatives. Text still uses csvCell. */
export function csvNumber(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError('CSV number must be finite');
  return Number.isInteger(value) ? String(value) : minorAmount(value);
}

function money(minor: number): string {
  return minorAmount(minor);
}

function pay(day: SalesReportDay, key: 'cash' | 'card' | 'sadad' | 'pay_at_pickup') {
  return day.payments.find((line) => line.key === key) ?? { count: 0, amountMinor: 0 };
}

function row(cells: Array<string | number>): string {
  return cells.map((cell) => {
    if (typeof cell === 'number') return csvNumber(cell);
    if (/^-?\d+(\.\d+)?$/.test(cell)) return cell;
    return csvCell(cell);
  }).join(',');
}

export function salesReportCsv(report: SalesReport, menu: MenuData, allBranches: boolean): string {
  const branches = configuredBranches(menu.branches);
  const nameOf = (id: string) => branches.find((branch) => branch.slug === id)?.name ?? id;
  const includePickup = report.totals.payments.some((line) => line.key === 'pay_at_pickup');
  const lines: string[] = [];
  if (report.testEnvironment) lines.push(row(['Test environment, not live sales']));
  if (report.provisional) lines.push(row(['Provisional']));
  lines.push(row(['Sales report']));
  lines.push(row(['From', report.period.from]));
  lines.push(row(['To', report.period.to]));
  lines.push(row(['Start', report.period.startAt]));
  lines.push(row(['End', report.period.endAt]));
  lines.push(row(['Convention', report.period.convention]));
  lines.push(row(['A. Net sales', money(report.totals.netSalesMinor)]));
  lines.push(row(['Item discounts', money(report.totals.itemDiscountMinor)]));
  lines.push(row(['Complimentary items', money(report.totals.complimentaryMinor)]));
  lines.push(row(['B. Tax', 'Not recorded']));
  lines.push(row(['C. Discount', money(report.totals.discountMinor)]));
  lines.push(row(['Order discounts', money(report.totals.orderDiscountMinor)]));
  lines.push(row(['Coupons', money(report.totals.couponMinor)]));
  lines.push(row(['D. Surcharge', 'Not recorded']));
  lines.push(row(['E. Round off', 'Not recorded']));
  lines.push(row(['F. Gratuity', 'Not recorded']));
  lines.push(row(['G. Final sales (QAR)', money(report.totals.finalSalesMinor)]));
  lines.push(row(['Number of sales', report.totals.salesCount]));
  lines.push(row(['Complimentary orders', report.totals.complimentaryCount]));
  lines.push(row(['Average per sale', money(report.totals.averagePerSaleMinor)]));
  lines.push(row(['Recorded payments', money(report.totals.recordedPaymentsMinor)]));
  lines.push(row(['Payment bridge', money(report.totals.paymentBridgeMinor)]));
  lines.push(row(['Settled adjustments', money(report.totals.settledAdjustmentMinor)]));
  lines.push(row(['Still owed back', money(report.totals.owedBackMinor)]));
  lines.push(row(['Voids', report.voids.count, money(report.voids.amountMinor)]));
  lines.push(row(['Refunds', report.refunds.count, money(report.refunds.amountMinor)]));
  lines.push(row(['Unpaid', report.unpaid.count, money(report.unpaid.amountMinor)]));
  lines.push(row(['Late or voided Sadad payments', report.latePayments.count, money(report.latePayments.amountMinor)]));
  lines.push(row(['Mock payments excluded', report.mockExcluded.count, money(report.mockExcluded.amountMinor)]));

  const headers = [
    'Business day',
    ...(allBranches ? ['Branch'] : []),
    'Sales count',
    'Item discounts',
    'Order discounts',
    'Coupons',
    'Final sales',
    'Cash count',
    'Cash amount',
    'Card count',
    'Card amount',
    'Sadad count',
    'Sadad amount',
    ...(includePickup ? ['Pay at pickup count', 'Pay at pickup amount'] : []),
    'Voids',
    'Refunds',
  ];
  lines.push(headers.map(csvCell).join(','));

  const source = allBranches ? report.branchDays : report.days;
  for (const day of source) {
    const cash = pay(day, 'cash');
    const card = pay(day, 'card');
    const sadad = pay(day, 'sadad');
    const pickup = pay(day, 'pay_at_pickup');
    lines.push(row([
      day.date,
      ...(allBranches && 'branchId' in day ? [nameOf(String(day.branchId))] : []),
      day.salesCount,
      money(day.itemDiscountMinor),
      money(day.orderDiscountMinor),
      money(day.couponMinor),
      money(day.finalSalesMinor),
      cash.count,
      money(cash.amountMinor),
      card.count,
      money(card.amountMinor),
      sadad.count,
      money(sadad.amountMinor),
      ...(includePickup ? [pickup.count, money(pickup.amountMinor)] : []),
      money(day.voidMinor),
      money(day.refundMinor),
    ]));
  }

  lines.push(row(['Reconciliation']));
  lines.push(['Payment', 'Saved closed', 'Open shifts', 'Outside shifts', 'Crossing boundary', 'After close', 'Report'].map(csvCell).join(','));
  for (const line of report.reconciliation.lines) {
    if (line.key === 'pay_at_pickup' && !includePickup) continue;
    lines.push(row([
      line.key === 'cash' ? 'Cash' : line.key === 'card' ? 'Card' : line.key === 'sadad' ? 'Sadad' : 'Pay at pickup',
      money(line.savedClosedMinor),
      money(line.openShiftMinor),
      money(line.outsideShiftMinor),
      money(line.crossingBoundaryMinor),
      money(line.afterCloseMinor),
      money(line.reportMinor),
    ]));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}
