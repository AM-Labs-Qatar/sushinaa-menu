import { configuredBranches } from '@/branches/branches';
import type { MenuData } from '@/cms/schema';
import { formatQatarDateTime } from '@/lib/datetime';
import { formatMinor } from '@/lib/money';
import { receiptBranchPhone } from './ticket';
import type { SalesReport, SalesReportCellKind, SalesReportTable } from './sales-report';

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const PRINT_IDS = new Set([
  'key-figures',
  'sales-summary',
  'payments',
  'payment-reconciliation',
  'channels',
  'categories',
  'discount-reasons',
  'voids',
  'refunds',
  'warnings',
]);

const PRINT_CSS = `
@page { size: 80mm auto; margin: 0; }
html, body { width: 80mm; margin: 0; padding: 0; background: #fff; color: #000; }
.ticket-sheet { box-sizing: border-box; width: 80mm; max-width: 80mm; margin: 0; padding: 4mm; color: #000; background: #fff; font: 10.5pt/1.3 Arial, Helvetica, sans-serif; text-align: left; }
.ticket-sheet * { box-sizing: border-box; }
.thermal-brand { text-align: center; margin-bottom: 1.5mm; }
.thermal-logo { display: block; width: 38mm; height: 36.5mm; object-fit: contain; margin: 0 auto 2mm; }
.thermal-brand h1 { margin: 0; font-size: 15pt; font-weight: 500; line-height: 1.2; }
.thermal-branch, .ticket-sheet p, .ticket-sheet h2 { margin: 0.4mm 0; }
.ticket-sheet h2 { font-size: 11pt; font-weight: 600; }
.thermal-row { display: flex; align-items: baseline; justify-content: space-between; gap: 3mm; }
.thermal-row > :first-child { flex: 1; min-width: 0; text-align: left; }
.thermal-row > :last-child { flex: none; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.thermal-detail { margin: 0 0 1.2mm; }
.thermal-detail p { margin: 0.2mm 0; }
.thermal-rule { border: 0; border-top: 1px dashed #000; margin: 2.5mm 0; }
`;

function shown(value: string | number, kind: SalesReportCellKind | undefined) {
  if (typeof value !== 'number') return value;
  if (kind === 'money') return formatMinor(value, 'en');
  if (kind === 'share') return `${(value / 100).toFixed(1)}%`;
  return String(value);
}

function section(table: SalesReportTable) {
  const lines = [`<h2>${escapeHtml(table.title)}</h2>`];
  if (table.note) lines.push(`<p>${escapeHtml(table.note)}</p>`);
  for (const row of table.rows) {
    const label = String(row.values[0] ?? '');
    if (row.values.length === 2) {
      const amount = shown(row.values[1], row.kinds?.[1] ?? table.columns[1]?.kind);
      lines.push(`<p class="thermal-row"><span>${escapeHtml(label)}</span><span>${escapeHtml(String(amount))}</span></p>`);
      continue;
    }
    lines.push(`<div class="thermal-detail"><p>${escapeHtml(label)}</p>`);
    row.values.slice(1).forEach((value, index) => {
      const column = table.columns[index + 1];
      const amount = shown(value, row.kinds?.[index + 1] ?? column?.kind);
      lines.push(`<p class="thermal-row"><span>${escapeHtml(column?.label ?? '')}</span><span>${escapeHtml(String(amount))}</span></p>`);
    });
    lines.push('</div>');
  }
  return lines.join('');
}

export function salesReportPrintHtml(report: SalesReport, menu: MenuData, branchId?: string): string {
  const branches = configuredBranches(menu.branches);
  const selected = branchId ? branches.find((branch) => branch.slug === branchId) : null;
  const logo = menu.settings.documentLogo || menu.settings.logo || '/brand/logo.svg';
  const branchName = selected ? selected.name : 'All branches';
  const phone = selected ? receiptBranchPhone(selected.slug, menu.branches) : null;
  const lines = [
    `<article class="ticket-sheet" dir="ltr">`,
    `<header class="thermal-brand"><img class="thermal-logo" src="${escapeHtml(logo)}" alt="Sushinaa" width="144" height="138" /><h1>Sales summary</h1><p class="thermal-branch">${escapeHtml(phone ? `${branchName} ${phone}` : branchName)}</p></header>`,
    report.testEnvironment ? '<p>Test environment, not live sales</p>' : '',
    report.provisional ? `<p>Provisional, includes sales up to ${escapeHtml(formatQatarDateTime(report.period.dataEndAt))}</p>` : '',
    `<p>Period: ${escapeHtml(report.period.from)} to ${escapeHtml(report.period.to)}</p>`,
    `<p>${escapeHtml(report.period.convention)}</p>`,
    '<hr class="thermal-rule" />',
    ...report.tables.filter((table) => PRINT_IDS.has(table.id)).map(section),
    `<p>Printed ${escapeHtml(formatQatarDateTime(report.generatedAt))} Qatar</p>`,
    '</article>',
  ];
  return `<!doctype html><html><head><meta charset="utf-8" /><title>Sales summary</title><style>${PRINT_CSS}</style></head><body>${lines.join('')}</body></html>`;
}
