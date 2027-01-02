import { configuredBranches } from '@/branches/branches';
import type { MenuData } from '@/cms/schema';
import { formatQatarDateTime } from '@/lib/datetime';
import { formatMinor } from '@/lib/money';
import { receiptBranchPhone } from './ticket';
import type { SalesReport } from './sales-report';

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const PRINT_CSS = `
@page { size: 80mm auto; margin: 0; }
html, body { width: 80mm; margin: 0; padding: 0; background: #fff; color: #000; }
.ticket-sheet { box-sizing: border-box; width: 80mm; max-width: 80mm; margin: 0; padding: 4mm; color: #000; background: #fff; font: 10.5pt/1.3 Arial, Helvetica, sans-serif; text-align: left; }
.ticket-sheet * { box-sizing: border-box; }
.thermal-brand { text-align: center; margin-bottom: 1.5mm; }
.thermal-logo { display: block; width: 38mm; height: 36.5mm; object-fit: contain; margin: 0 auto 2mm; }
.thermal-brand h1 { margin: 0; font-size: 15pt; font-weight: 500; line-height: 1.2; }
.thermal-branch, .ticket-sheet p { margin: 0.4mm 0; }
.thermal-row { display: flex; align-items: baseline; justify-content: space-between; gap: 3mm; }
.thermal-row > :first-child { flex: 1; min-width: 0; text-align: left; }
.thermal-row > :last-child { flex: none; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.thermal-rule { border: 0; border-top: 1px dashed #000; margin: 2.5mm 0; }
`;

function row(label: string, amount: string) {
  return `<p class="thermal-row"><span>${escapeHtml(label)}</span><span>${escapeHtml(amount)}</span></p>`;
}

export function salesReportPrintHtml(report: SalesReport, menu: MenuData, branchId?: string): string {
  const branches = configuredBranches(menu.branches);
  const selected = branchId ? branches.find((branch) => branch.slug === branchId) : null;
  const logo = menu.settings.documentLogo || menu.settings.logo || '/brand/logo.svg';
  const branchName = selected ? selected.name : 'All branches';
  const phone = selected ? receiptBranchPhone(selected.slug, menu.branches) : null;
  const money = (minor: number) => formatMinor(minor, 'en');
  const lines = [
    `<article class="ticket-sheet" dir="ltr">`,
    `<header class="thermal-brand"><img class="thermal-logo" src="${escapeHtml(logo)}" alt="Sushinaa" width="144" height="138" /><h1>Sushinaa Restaurant</h1><p class="thermal-branch">${escapeHtml(phone ? `${branchName} - ${phone}` : branchName)}</p></header>`,
    report.testEnvironment ? '<p>Test environment, not live sales</p>' : '',
    report.provisional ? '<p>Provisional</p>' : '',
    `<p>Sales date range: ${escapeHtml(report.period.from)} to ${escapeHtml(report.period.to)}</p>`,
    `<p>Start: ${escapeHtml(formatQatarDateTime(report.period.startAt))} Qatar</p>`,
    `<p>End: ${escapeHtml(formatQatarDateTime(report.period.endAt))} Qatar</p>`,
    `<p>${escapeHtml(report.period.convention)}</p>`,
    ...(!selected ? branches.map((branch) => {
      const branchPhone = receiptBranchPhone(branch.slug, menu.branches);
      return `<p>${escapeHtml(branchPhone ? `${branch.name} ${branchPhone}` : branch.name)}</p>`;
    }) : []),
    '<hr class="thermal-rule" />',
    row('A. Net sales', money(report.totals.netSalesMinor)),
    row('Item discounts', money(report.totals.itemDiscountMinor)),
    row('B. Tax', 'Not recorded'),
    row('C. Discount', money(report.totals.discountMinor)),
    row('D. Surcharge', 'Not recorded'),
    row('E. Round off', 'Not recorded'),
    row('F. Gratuity', 'Not recorded'),
    row('G. Final sales (QAR)', money(report.totals.finalSalesMinor)),
    '<hr class="thermal-rule" />',
    ...report.totals.payments.map((line) => row(`${line.label} ${line.count}`, money(line.amountMinor))),
    row('Number of sales', String(report.totals.salesCount)),
    row('Average per sale', money(report.totals.averagePerSaleMinor)),
    `<p>Printed ${escapeHtml(formatQatarDateTime(report.generatedAt))} Qatar</p>`,
    '</article>',
  ];
  return `<!doctype html><html><head><meta charset="utf-8" /><title>Sales report</title><style>${PRINT_CSS}</style></head><body>${lines.join('')}</body></html>`;
}
