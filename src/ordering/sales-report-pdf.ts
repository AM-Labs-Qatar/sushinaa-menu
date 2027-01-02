import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { configuredBranches } from '@/branches/branches';
import type { MenuData } from '@/cms/schema';
import { db } from '@/cms/db';
import { formatQatarDateTime } from '@/lib/datetime';
import { minorAmount } from '@/lib/money';
import { receiptBranchPhone } from './ticket';
import type { SalesReport, SalesReportCellKind, SalesReportTable } from './sales-report';

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = 36;
const FOOTER = 28;

type Palette = { ink: RGB; muted: RGB; line: RGB; accent: RGB; wash: RGB };

function token(css: string, name: string): RGB {
  const match = css.match(new RegExp(`${name}:\\s*#([0-9a-fA-F]{6})`));
  const hex = match?.[1] ?? '18212f';
  return rgb(parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255);
}

function palette(): Palette {
  const css = readFileSync(join(process.cwd(), 'src/app/admin/admin.css'), 'utf8');
  const line = token(css, '--color-admin-line');
  return {
    ink: token(css, '--color-admin-ink'),
    muted: token(css, '--color-admin-muted'),
    line,
    accent: token(css, '--color-admin-accent'),
    wash: rgb(line.red * 0.35 + 0.65, line.green * 0.35 + 0.65, line.blue * 0.35 + 0.65),
  };
}

function grouped(minor: number) {
  const raw = minorAmount(minor);
  const sign = raw.startsWith('-') ? '-' : '';
  const [whole, frac] = raw.replace('-', '').split('.');
  return `${sign}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac}`;
}

function shown(value: string | number, kind: SalesReportCellKind | undefined) {
  if (typeof value !== 'number') return value;
  if (kind === 'money') return grouped(value);
  if (kind === 'share') return `${(value / 100).toFixed(1)}%`;
  return String(value);
}

type Draw = {
  doc: PDFDocument;
  page: PDFPage;
  font: PDFFont;
  bold: PDFFont;
  arabic: PDFFont | null;
  y: number;
  colors: Palette;
  period: string;
};

function fontFor(draw: Draw, value: string, bold = false) {
  if (/[\u0600-\u06FF]/.test(value) && draw.arabic) return draw.arabic;
  return bold ? draw.bold : draw.font;
}

function newPage(draw: Draw) {
  draw.page = draw.doc.addPage([PAGE.width, PAGE.height]);
  draw.y = PAGE.height - MARGIN - 18;
  draw.page.drawText('Sales summary', { x: MARGIN, y: PAGE.height - MARGIN, size: 9, font: draw.bold, color: draw.colors.ink });
  const width = draw.font.widthOfTextAtSize(draw.period, 9);
  draw.page.drawText(draw.period, { x: PAGE.width - MARGIN - width, y: PAGE.height - MARGIN, size: 9, font: draw.font, color: draw.colors.muted });
}

function ensure(draw: Draw, need: number) {
  if (draw.y - need >= MARGIN + FOOTER) return;
  newPage(draw);
}

function wrap(font: PDFFont, value: string, size: number, width: number) {
  const words = value.split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines: string[] = [];
  let current = words[0];
  for (const word of words.slice(1)) {
    const next = `${current} ${word}`;
    if (font.widthOfTextAtSize(next, size) <= width) current = next;
    else {
      lines.push(current);
      current = word;
    }
  }
  lines.push(current);
  return lines;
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

function columnWidths(table: SalesReportTable) {
  const usable = PAGE.width - MARGIN * 2;
  const weights = table.columns.map((column) => (column.kind === 'text' ? 2.2 : 1));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => (usable * weight) / total);
}

function rowHeight(draw: Draw, table: SalesReportTable, values: Array<string | number>, kinds: SalesReportCellKind[] | undefined, widths: number[]) {
  let lines = 1;
  values.forEach((value, index) => {
    const text = shown(value, kinds?.[index] ?? table.columns[index]?.kind);
    lines = Math.max(lines, wrap(draw.font, text, 8, widths[index] - 6).length);
  });
  return lines * 11 + 4;
}

function headerLines(draw: Draw, table: SalesReportTable, widths: number[]) {
  return table.columns.map((column, index) => wrap(draw.bold, column.label, 6.5, Math.max(12, widths[index] - 6)));
}

function headerHeight(draw: Draw, table: SalesReportTable, widths: number[]) {
  const lines = Math.max(1, ...headerLines(draw, table, widths).map((item) => item.length));
  return lines * 9 + 6;
}

function drawHeaderRow(draw: Draw, table: SalesReportTable, widths: number[]) {
  const lines = headerLines(draw, table, widths);
  const height = headerHeight(draw, table, widths);
  draw.page.drawRectangle({ x: MARGIN, y: draw.y - height + 4, width: PAGE.width - MARGIN * 2, height, color: draw.colors.wash });
  let x = MARGIN;
  table.columns.forEach((column, index) => {
    const right = column.kind !== 'text' || table.rows.some((row) => typeof row.values[index] === 'number');
    lines[index].forEach((label, lineIndex) => {
      const textWidth = draw.bold.widthOfTextAtSize(label, 6.5);
      draw.page.drawText(label, {
        x: right ? x + widths[index] - 3 - textWidth : x + 3,
        y: draw.y - 8 - lineIndex * 9,
        size: 6.5,
        font: draw.bold,
        color: draw.colors.ink,
      });
    });
    x += widths[index];
  });
  draw.y -= height;
}

function drawDataRow(draw: Draw, table: SalesReportTable, row: SalesReportTable['rows'][number], widths: number[], accent: boolean) {
  const height = rowHeight(draw, table, row.values, row.kinds, widths);
  if (row.total) {
    draw.page.drawRectangle({ x: MARGIN, y: draw.y - height + 4, width: PAGE.width - MARGIN * 2, height, color: draw.colors.wash });
  }
  let x = MARGIN;
  const font = row.total ? draw.bold : draw.font;
  const color = accent ? draw.colors.accent : draw.colors.ink;
  row.values.forEach((value, index) => {
    const kind = row.kinds?.[index] ?? table.columns[index]?.kind;
    const text = shown(value, kind);
    const lines = wrap(fontFor(draw, text, row.total), text, 8, widths[index] - 6);
    lines.forEach((line, lineIndex) => {
      const face = fontFor(draw, line, row.total);
      const textWidth = face.widthOfTextAtSize(line, 8);
      const right = kind !== 'text' || typeof value === 'number';
      draw.page.drawText(line, {
        x: right ? x + widths[index] - 4 - textWidth : x + 3,
        y: draw.y - 8 - lineIndex * 11,
        size: 8,
        font: face,
        color,
      });
    });
    x += widths[index];
  });
  void font;
  draw.y -= height;
}

function sectionHeight(draw: Draw, table: SalesReportTable, rows: SalesReportTable['rows']) {
  const widths = columnWidths(table);
  let height = 22 + headerHeight(draw, table, widths);
  if (table.note) height += wrap(draw.font, table.note, 8, PAGE.width - MARGIN * 2).length * 11 + 4;
  for (const row of rows) height += rowHeight(draw, table, row.values, row.kinds, widths);
  return height;
}

function visibleRows(report: SalesReport, table: SalesReportTable) {
  if (table.id !== 'daily' || report.days.length <= 31) return table.rows;
  return table.rows.filter((row) => row.total || Number(row.values[1]) > 0);
}

function drawSection(draw: Draw, report: SalesReport, table: SalesReportTable) {
  const rows = visibleRows(report, table);
  const widths = columnWidths(table);
  const full = sectionHeight(draw, table, rows);
  const pageRoom = PAGE.height - MARGIN - FOOTER - 18;
  if (full <= pageRoom && draw.y - full < MARGIN + FOOTER) newPage(draw);
  else ensure(draw, 40);

  draw.page.drawText(table.title, { x: MARGIN, y: draw.y, size: 12, font: draw.bold, color: draw.colors.ink });
  draw.y -= 16;
  if (table.note) {
    for (const line of wrap(draw.font, table.note, 8, PAGE.width - MARGIN * 2)) {
      ensure(draw, 12);
      draw.page.drawText(line, { x: MARGIN, y: draw.y, size: 8, font: draw.font, color: draw.colors.muted });
      draw.y -= 11;
    }
  }
  drawHeaderRow(draw, table, widths);
  rows.forEach((row, index) => {
    const height = rowHeight(draw, table, row.values, row.kinds, widths);
    const next = rows[index + 1];
    const keep = row.total || (next?.total && draw.y - height - rowHeight(draw, table, next.values, next.kinds, widths) < MARGIN + FOOTER);
    if (draw.y - height < MARGIN + FOOTER || (keep && next?.total && index < rows.length - 1 && draw.y - height < MARGIN + FOOTER + 16)) {
      newPage(draw);
      draw.page.drawText(`${table.title} (continued)`, { x: MARGIN, y: draw.y, size: 11, font: draw.bold, color: draw.colors.ink });
      draw.y -= 16;
      drawHeaderRow(draw, table, widths);
    }
    const accent = row.total === true && (table.id === 'sales-summary' || table.id === 'key-figures');
    drawDataRow(draw, table, row, widths, accent && String(row.values[0]) === 'Net sales');
  });
  draw.y -= 10;
}

export async function salesReportPdf(
  report: SalesReport,
  menu: MenuData,
  options: { branchId?: string; allBranches: boolean },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const latin = await doc.embedFont(readFileSync(join(process.cwd(), 'src/fonts/KautivaProC-Regular.otf')));
  const bold = await doc.embedFont(readFileSync(join(process.cwd(), 'src/fonts/KautivaProC-Bold.otf')));
  let arabic: PDFFont | null = null;
  try {
    arabic = await doc.embedFont(readFileSync(join(process.cwd(), 'src/fonts/ArbFONTS-Greta-Arabic-Medium.woff2')));
  } catch {
    arabic = null;
  }
  const colors = palette();
  const period = `${report.period.from} to ${report.period.to}`;
  const page = doc.addPage([PAGE.width, PAGE.height]);
  const draw: Draw = { doc, page, font: latin, bold, arabic, y: PAGE.height - MARGIN, colors, period };

  const logo = await logoBytes(menu.settings.documentLogo || menu.settings.logo);
  if (logo) {
    const image = logo.type === 'png' ? await doc.embedPng(logo.bytes) : await doc.embedJpg(logo.bytes);
    const height = 42;
    const width = image.width * (height / image.height);
    draw.page.drawImage(image, { x: MARGIN, y: draw.y - height, width, height });
    draw.y -= height + 10;
  }

  draw.page.drawText('Sales summary', { x: MARGIN, y: draw.y, size: 18, font: bold, color: colors.ink });
  draw.y -= 22;

  const branches = configuredBranches(menu.branches);
  const branchName = options.allBranches
    ? 'All branches'
    : branches.find((item) => item.slug === options.branchId)?.name ?? 'Branch';
  const phone = !options.allBranches && options.branchId ? receiptBranchPhone(options.branchId, menu.branches) : null;
  const details: Array<[string, string]> = [
    ['Branch', branchName],
    ['Period', period],
    ['Generated', `${formatQatarDateTime(report.generatedAt)} Qatar`],
  ];
  if (phone) details.push(['Phone', phone]);
  details.forEach((pair, index) => {
    const column = index % 2;
    const x = MARGIN + column * 260;
    if (column === 0 && index > 0) draw.y -= 14;
    draw.page.drawText(pair[0], { x, y: draw.y, size: 8, font: latin, color: colors.muted });
    draw.page.drawText(pair[1], { x: x + 62, y: draw.y, size: 9, font: latin, color: colors.ink });
  });
  draw.y -= 16;
  draw.page.drawText(report.period.convention, { x: MARGIN, y: draw.y, size: 8, font: latin, color: colors.muted });
  draw.y -= 12;
  if (report.testEnvironment) {
    draw.page.drawText('Test environment, not live sales', { x: MARGIN, y: draw.y, size: 9, font: bold, color: colors.ink });
    draw.y -= 12;
  }
  if (report.provisional) {
    draw.page.drawText(`Provisional, includes sales up to ${formatQatarDateTime(report.period.dataEndAt)}`, { x: MARGIN, y: draw.y, size: 9, font: latin, color: colors.ink });
    draw.y -= 12;
  }
  draw.y -= 6;

  for (const table of report.tables) drawSection(draw, report, table);

  const pages = doc.getPages();
  pages.forEach((item, index) => {
    const label = `Page ${index + 1} of ${pages.length}`;
    const width = latin.widthOfTextAtSize(label, 8);
    item.drawText(label, { x: PAGE.width - MARGIN - width, y: 16, size: 8, font: latin, color: colors.muted });
  });
  return doc.save();
}
