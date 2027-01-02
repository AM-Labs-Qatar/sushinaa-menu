import { configuredBranches } from '@/branches/branches';
import type { MenuData } from '@/cms/schema';
import { minorAmount } from '@/lib/money';
import { csvCell } from './order-export';
import type { SalesReport, SalesReportCellKind, SalesReportDay, SalesReportTable } from './sales-report';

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

function cell(value: string | number, kind: SalesReportCellKind | undefined): string | number {
  if (typeof value !== 'number') return value;
  if (kind === 'money') return money(value);
  if (kind === 'share') return (value / 100).toFixed(1);
  return value;
}

function writeTable(lines: string[], table: SalesReportTable) {
  lines.push(row([table.title]));
  if (table.note) lines.push(row([table.note]));
  lines.push(table.columns.map((column) => csvCell(column.label)).join(','));
  for (const item of table.rows) {
    lines.push(row(item.values.map((value, index) => cell(value, item.kinds?.[index] ?? table.columns[index]?.kind))));
  }
  lines.push('');
}

export function salesReportCsv(report: SalesReport, menu: MenuData, allBranches: boolean): string {
  const branches = configuredBranches(menu.branches);
  const nameOf = (id: string) => branches.find((branch) => branch.slug === id)?.name ?? id;
  const includePickup = report.totals.payments.some((line) => line.key === 'pay_at_pickup');
  const lines: string[] = [];
  if (report.testEnvironment) lines.push(row(['Test environment, not live sales']));
  if (report.provisional) lines.push(row(['Provisional']));
  lines.push(row(['Sales summary']));
  lines.push(row(['From', report.period.from]));
  lines.push(row(['To', report.period.to]));
  lines.push(row(['Convention', report.period.convention]));
  lines.push('');

  for (const table of report.tables) writeTable(lines, table);

  const headers = [
    'Business day',
    ...(allBranches ? ['Branch'] : []),
    'Number of sales',
    'Gross sales (QAR)',
    'Discounts and comps (QAR)',
    'Net sales (QAR)',
    'Cash count',
    'Cash (QAR)',
    'Card count',
    'Card (QAR)',
    'Sadad count',
    'Sadad (QAR)',
    ...(includePickup ? ['Pay at pickup count', 'Pay at pickup (QAR)'] : []),
    'Payment adjustments (QAR)',
  ];
  lines.push(row(['Daily sales by branch and day']));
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
      money(day.grossSalesMinor),
      money(day.discountsAndCompsMinor),
      money(day.netSalesMinor),
      cash.count,
      money(cash.amountMinor),
      card.count,
      money(card.amountMinor),
      sadad.count,
      money(sadad.amountMinor),
      ...(includePickup ? [pickup.count, money(pickup.amountMinor)] : []),
      money(day.paymentAdjustmentsMinor),
    ]));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}
