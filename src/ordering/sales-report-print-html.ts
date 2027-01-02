import { configuredBranches } from '@/branches/branches';
import type { MenuData } from '@/cms/schema';
import { formatQatarDateTime } from '@/lib/datetime';
import { formatMinor } from '@/lib/money';
import { receiptBranchPhone } from './ticket';
import type { SalesReport } from './sales-report';

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function salesReportPrintHtml(report: SalesReport, menu: MenuData, branchId?: string): string {
  const branches = configuredBranches(menu.branches);
  const selected = branchId ? branches.find((branch) => branch.slug === branchId) : null;
  const logo = menu.settings.documentLogo || menu.settings.logo || '/brand/logo.svg';
  const branchName = selected ? selected.name : 'All branches';
  const phone = selected ? receiptBranchPhone(selected.slug, menu.branches) : null;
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
    `<p>A. Net sales ${escapeHtml(formatMinor(report.totals.netSalesMinor, 'en'))}</p>`,
    `<p>Item discounts ${escapeHtml(formatMinor(report.totals.itemDiscountMinor, 'en'))}</p>`,
    '<p>B. Tax Not recorded</p>',
    `<p>C. Discount ${escapeHtml(formatMinor(report.totals.discountMinor, 'en'))}</p>`,
    '<p>D. Surcharge Not recorded</p>',
    '<p>E. Round off Not recorded</p>',
    '<p>F. Gratuity Not recorded</p>',
    `<p>G. Final sales (QAR) ${escapeHtml(formatMinor(report.totals.finalSalesMinor, 'en'))}</p>`,
    ...report.totals.payments.map((line) => `<p>${escapeHtml(line.label)} ${line.count} ${escapeHtml(formatMinor(line.amountMinor, 'en'))}</p>`),
    `<p>Number of sales ${report.totals.salesCount}</p>`,
    `<p>Average per sale ${escapeHtml(formatMinor(report.totals.averagePerSaleMinor, 'en'))}</p>`,
    `<p>Printed ${escapeHtml(formatQatarDateTime(report.generatedAt))} Qatar</p>`,
    '</article>',
  ];
  return `<!doctype html><html><head><meta charset="utf-8" /><title>Sales report</title></head><body>${lines.join('')}</body></html>`;
}
