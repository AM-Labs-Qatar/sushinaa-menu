import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { configuredBranches } from '@/branches/branches';
import type { MenuData } from '@/cms/schema';
import { db } from '@/cms/db';
import { formatQatarDateTime } from '@/lib/datetime';
import { minorAmount } from '@/lib/money';
import { receiptBranchPhone } from './ticket';
import type { ReportPaymentKey, SalesReport } from './sales-report';

const RECONCILIATION_LABEL: Record<ReportPaymentKey, string> = {
  cash: 'Cash',
  card: 'Card',
  sadad: 'Sadad',
  pay_at_pickup: 'Pay at pickup',
};

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = 40;

type Draw = {
  doc: PDFDocument;
  page: PDFPage;
  font: PDFFont;
  arabic: PDFFont | null;
  y: number;
};

function money(minor: number) {
  return `${minorAmount(minor)} QAR`;
}

function ensure(draw: Draw, need: number) {
  if (draw.y - need >= MARGIN) return;
  draw.page = draw.doc.addPage([PAGE.width, PAGE.height]);
  draw.y = PAGE.height - MARGIN;
}

function text(draw: Draw, value: string, size = 10, x = MARGIN) {
  ensure(draw, size + 6);
  const font = /[\u0600-\u06FF]/.test(value) && draw.arabic ? draw.arabic : draw.font;
  draw.page.drawText(value, { x, y: draw.y, size, font, color: rgb(0.1, 0.1, 0.1) });
  draw.y -= size + 6;
}

function pair(draw: Draw, label: string, value: string) {
  ensure(draw, 16);
  draw.page.drawText(label, { x: MARGIN, y: draw.y, size: 10, font: draw.font, color: rgb(0.1, 0.1, 0.1) });
  const width = draw.font.widthOfTextAtSize(value, 10);
  draw.page.drawText(value, { x: PAGE.width - MARGIN - width, y: draw.y, size: 10, font: draw.font, color: rgb(0.1, 0.1, 0.1) });
  draw.y -= 16;
}

async function asPdfImage(bytes: Uint8Array, type: string): Promise<{ bytes: Uint8Array; type: 'png' | 'jpg' } | null> {
  if (type.includes('png')) return { bytes, type: 'png' };
  if (type.includes('jpeg') || type.includes('jpg')) return { bytes, type: 'jpg' };
  try {
    const sharp = (await import('sharp')).default;
    const png = await sharp(bytes).png().toBuffer();
    return { bytes: png, type: 'png' };
  } catch {
    return null;
  }
}

async function logoBytes(path: string | undefined): Promise<{ bytes: Uint8Array; type: 'png' | 'jpg' } | null> {
  if (!path) return null;
  try {
    if (path.startsWith('/api/media/')) {
      const row = (await db.execute({ sql: 'SELECT content, type FROM media WHERE id=?', args: [path.slice('/api/media/'.length)] })).rows[0];
      if (!row) return null;
      const bytes = row.content instanceof Uint8Array ? row.content : new Uint8Array(row.content as ArrayBuffer);
      return asPdfImage(bytes, String(row.type));
    }
    const bytes = readFileSync(join(process.cwd(), 'public', path.replace(/^\//, '')));
    const lower = path.toLowerCase();
    if (lower.endsWith('.png')) return { bytes, type: 'png' };
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return { bytes, type: 'jpg' };
    return asPdfImage(bytes, lower.endsWith('.svg') ? 'image/svg+xml' : 'image');
  } catch {
    return null;
  }
}

export async function salesReportPdf(
  report: SalesReport,
  menu: MenuData,
  options: { branchId?: string; allBranches: boolean },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const latin = await doc.embedFont(readFileSync(join(process.cwd(), 'src/fonts/KautivaProC-Regular.otf')));
  let arabic: PDFFont | null = null;
  try {
    arabic = await doc.embedFont(readFileSync(join(process.cwd(), 'src/fonts/ArbFONTS-Greta-Arabic-Medium.woff2')));
  } catch {
    arabic = null;
  }
  const page = doc.addPage([PAGE.width, PAGE.height]);
  const draw: Draw = { doc, page, font: latin, arabic, y: PAGE.height - MARGIN };

  const logo = await logoBytes(menu.settings.documentLogo || menu.settings.logo);
  if (logo) {
    const image = logo.type === 'png' ? await doc.embedPng(logo.bytes) : await doc.embedJpg(logo.bytes);
    const height = 48;
    const width = image.width * (height / image.height);
    draw.page.drawImage(image, { x: MARGIN, y: draw.y - height, width, height });
    draw.y -= height + 12;
  }

  const branches = configuredBranches(menu.branches);
  text(draw, 'Sushinaa Restaurant', 16);
  if (options.allBranches) {
    text(draw, 'All branches', 12);
    for (const branch of branches) {
      const phone = receiptBranchPhone(branch.slug, menu.branches);
      text(draw, phone ? `${branch.name}  ${phone}` : branch.name, 10);
    }
  } else if (options.branchId) {
    const branch = branches.find((item) => item.slug === options.branchId);
    const phone = receiptBranchPhone(options.branchId, menu.branches);
    text(draw, branch ? (phone ? `${branch.name}  ${phone}` : branch.name) : options.branchId, 12);
  }

  if (report.testEnvironment) text(draw, 'Test environment, not live sales', 11);
  if (report.provisional) text(draw, 'Provisional', 11);
  text(draw, `Sales date range: ${report.period.from} to ${report.period.to}`, 11);
  text(draw, `Start: ${formatQatarDateTime(report.period.startAt)} Qatar`, 9);
  text(draw, `End: ${formatQatarDateTime(report.period.endAt)} Qatar`, 9);
  text(draw, report.period.convention, 9);
  draw.y -= 6;

  pair(draw, 'A. Net sales', money(report.totals.netSalesMinor));
  pair(draw, 'Item discounts', money(report.totals.itemDiscountMinor));
  pair(draw, 'Complimentary items', money(report.totals.complimentaryMinor));
  pair(draw, 'B. Tax', 'Not recorded');
  pair(draw, 'C. Discount', money(report.totals.discountMinor));
  pair(draw, 'D. Surcharge', 'Not recorded');
  pair(draw, 'E. Round off', 'Not recorded');
  pair(draw, 'F. Gratuity', 'Not recorded');
  pair(draw, 'G. Final sales (QAR)', money(report.totals.finalSalesMinor));
  draw.y -= 8;

  text(draw, 'Payment method', 12);
  pair(draw, 'Method', 'Count    Amount');
  for (const line of report.totals.payments) {
    pair(draw, line.label, `${line.count}    ${money(line.amountMinor)}`);
  }
  pair(draw, 'Number of sales', String(report.totals.salesCount));
  pair(draw, 'Complimentary orders', String(report.totals.complimentaryCount));
  pair(draw, 'Average per sale', money(report.totals.averagePerSaleMinor));
  draw.y -= 6;
  text(draw, `Final sales ${money(report.totals.finalSalesMinor)} plus the difference between recorded payments and current order totals equals total recorded payments ${money(report.totals.recordedPaymentsMinor)}.`, 9);
  pair(draw, 'Payment bridge', money(report.totals.paymentBridgeMinor));
  pair(draw, 'Settled adjustments', money(report.totals.settledAdjustmentMinor));
  pair(draw, 'Still owed back', money(report.totals.owedBackMinor));
  draw.y -= 6;

  pair(draw, 'Voids', `${report.voids.count}    ${money(report.voids.amountMinor)}`);
  text(draw, report.voids.basis, 8);
  pair(draw, 'Refunds', `${report.refunds.count}    ${money(report.refunds.amountMinor)}`);
  text(draw, report.refunds.basis, 8);
  pair(draw, 'Unpaid orders', `${report.unpaid.count}    ${money(report.unpaid.amountMinor)}`);
  pair(draw, 'Late or voided Sadad payments', `${report.latePayments.count}    ${money(report.latePayments.amountMinor)}`);
  pair(draw, 'Mock payments excluded', `${report.mockExcluded.count}    ${money(report.mockExcluded.amountMinor)}`);

  if (options.allBranches) {
    draw.y -= 6;
    text(draw, 'Branch summary', 12);
    for (const row of report.branches) {
      const branch = branches.find((item) => item.slug === row.branchId);
      pair(draw, branch?.name ?? row.branchId, `${row.salesCount}    ${money(row.finalSalesMinor)}`);
    }
  }

  draw.y -= 6;
  text(draw, 'Reconciliation', 12);
  for (const line of report.reconciliation.lines) {
    if (line.key === 'pay_at_pickup' && !report.totals.payments.some((item) => item.key === 'pay_at_pickup')) continue;
    text(draw, `${RECONCILIATION_LABEL[line.key]}: saved ${money(line.savedClosedMinor)} + open ${money(line.openShiftMinor)} + outside ${money(line.outsideShiftMinor)} + crossing ${money(line.crossingBoundaryMinor)} + after close ${money(line.afterCloseMinor)} = ${money(line.reportMinor)}`, 8);
  }

  draw.y -= 6;
  text(draw, 'Daily totals', 12);
  for (const day of report.days) {
    pair(draw, day.date, `${day.salesCount}    ${money(day.finalSalesMinor)}`);
  }

  if (report.warnings.length) {
    draw.y -= 6;
    text(draw, 'Data warnings', 12);
    for (const warning of report.warnings) {
      text(draw, `Order ${warning.orderNumber ?? warning.orderId}: stored ${money(warning.storedTotalMinor)}, replayed ${money(warning.replayedTotalMinor)}`, 8);
    }
  }

  draw.y -= 10;
  text(draw, `Printed ${formatQatarDateTime(report.generatedAt)} Qatar`, 9);
  return doc.save();
}
