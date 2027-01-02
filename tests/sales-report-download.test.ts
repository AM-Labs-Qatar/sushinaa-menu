import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { inflateSync } from 'node:zlib';
import { prepareTestDb } from './helpers/test-db';
import { menuSchema } from '../src/cms/schema';
import { csvNumber, salesReportCsv } from '../src/ordering/sales-report-csv';
import { csvCell } from '../src/ordering/order-export';

const nodeRequire = createRequire(import.meta.url);
const ADMIN_TOK = 'sales-admin-tok';
const STAFF_TOK = 'sales-staff-tok';

let db: typeof import('../src/cms/db')['db'];
let jsonRoute: typeof import('../src/app/api/admin/sales-report/route');
let csvRoute: typeof import('../src/app/api/admin/sales-report/csv/route');
let pdfRoute: typeof import('../src/app/api/admin/sales-report/pdf/route');
let printRoute: typeof import('../src/app/api/admin/sales-report/print/route');
let printPage: typeof import('../src/app/admin/sales-report/route');
let getSalesReport: typeof import('../src/ordering/sales-report')['getSalesReport'];
let dir: string;

function setCookie(token: string | null) {
  const headers = nodeRequire('next/headers') as { cookies: unknown };
  headers.cookies = async () => ({
    get: (name: string) => (name === 'sushinaa-admin' && token ? { value: token } : undefined),
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sn-sales-download-'));
  process.env.CMS_DATABASE_URL = `file:${dir}/menu.db`;
  process.env.VERCEL = '';
  process.env.VERCEL_ENV = '';
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  ({ db } = await import('../src/cms/db'));
  const menu = menuSchema.parse(JSON.parse(readFileSync('data/initial-menu.json', 'utf8')));
  await db.execute({ sql: 'INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)', args: [JSON.stringify(menu)] });
  const repo = await import('../src/ordering/checkout/repository');
  await repo.initOrders();
  jsonRoute = await import('../src/app/api/admin/sales-report/route');
  csvRoute = await import('../src/app/api/admin/sales-report/csv/route');
  pdfRoute = await import('../src/app/api/admin/sales-report/pdf/route');
  printRoute = await import('../src/app/api/admin/sales-report/print/route');
  printPage = await import('../src/app/admin/sales-report/route');
  ({ getSalesReport } = await import('../src/ordering/sales-report'));
  const now = new Date().toISOString();
  const expires = Date.now() + 3600_000;
  for (const [id, username, role, branch, tok] of [
    [randomUUID(), 'sales-admin', 'admin', null, ADMIN_TOK],
    [randomUUID(), 'sales-staff', 'branch_staff', 'down-town', STAFF_TOK],
  ] as const) {
    await db.execute({
      sql: 'INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,created_at,updated_at) VALUES (?,?,?,?,?,1,?,?)',
      args: [id, username, 'hash', role, branch, now, now],
    });
    await db.execute({
      sql: 'INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,1,?,?)',
      args: [createHash('sha256').update(tok).digest('hex'), id, expires, now],
    });
  }
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const url = 'http://localhost/api/admin/sales-report?period=month&month=2026-12';

function pdfStreams(bytes: Uint8Array) {
  const raw = Buffer.from(bytes);
  const streams: Buffer[] = [];
  const marker = Buffer.from('stream');
  let from = 0;
  while (from < raw.length) {
    const start = raw.indexOf(marker, from);
    if (start < 0) break;
    let dataStart = start + marker.length;
    if (raw[dataStart] === 0x0d) dataStart += 1;
    if (raw[dataStart] === 0x0a) dataStart += 1;
    const end = raw.indexOf(Buffer.from('endstream'), dataStart);
    if (end < 0) break;
    try {
      streams.push(inflateSync(raw.subarray(dataStart, end)));
    } catch {
      streams.push(raw.subarray(dataStart, end));
    }
    from = end + 9;
  }
  return streams;
}

function pdfText(bytes: Uint8Array) {
  const streams = pdfStreams(bytes);
  let cmap = new Map<string, string>();
  let latin = 0;
  for (const stream of streams) {
    const text = stream.toString('latin1');
    const block = text.match(/beginbfchar([\s\S]*?)endbfchar/);
    if (!block) continue;
    const next = new Map<string, string>();
    let score = 0;
    for (const match of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const code = parseInt(match[2], 16);
      next.set(match[1].toUpperCase(), String.fromCharCode(code));
      if (code >= 0x20 && code <= 0x7e) score += 1;
    }
    if (score > latin) {
      cmap = next;
      latin = score;
    }
  }
  const decoded: string[] = [];
  for (const stream of streams) {
    const text = stream.toString('latin1');
    for (const match of text.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) {
      const hex = match[1].toUpperCase();
      let line = '';
      for (let i = 0; i + 4 <= hex.length; i += 4) line += cmap.get(hex.slice(i, i + 4)) ?? '';
      decoded.push(line);
    }
  }
  return decoded.join('\n');
}

test('numeric CSV negatives stay numbers and formula text stays protected', () => {
  assert.equal(csvNumber(-480), '-480');
  assert.equal(csvCell('-4.80'), '"\'-4.80"');
  assert.equal(csvCell('=1+1'), '"\'=1+1"');
});

test('admin can download JSON, CSV and PDF; staff and signed-out requests are refused', async () => {
  const endpoints = [
    jsonRoute.GET,
    csvRoute.GET,
    pdfRoute.GET,
    printRoute.GET,
    printPage.GET,
  ];
  for (const handler of endpoints) {
    setCookie(null);
    const signedOut = await handler(new Request(url));
    assert.equal(signedOut.status, 401);
    setCookie(STAFF_TOK);
    const staff = await handler(new Request(url));
    assert.equal(staff.status, 403);
    const staffBody = await staff.text();
    assert.equal(staffBody.includes('finalSalesMinor'), false);
    assert.equal(staffBody.includes('QAR'), false);
  }

  setCookie(ADMIN_TOK);
  const json = await jsonRoute.GET(new Request(url));
  assert.equal(json.status, 200);
  assert.equal(json.headers.get('Cache-Control'), 'no-store');
  const report = await json.json() as { totals: { salesCount: number }; testEnvironment: boolean };
  assert.equal(report.totals.salesCount, 0);
  assert.equal(report.testEnvironment, true);

  const csv = await csvRoute.GET(new Request('http://localhost/api/admin/sales-report/csv?period=month&month=2026-12'));
  assert.equal(csv.status, 200);
  assert.equal(csv.headers.get('Cache-Control'), 'no-store');
  const csvBytes = new Uint8Array(await csv.arrayBuffer());
  assert.deepEqual([...csvBytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const csvText = new TextDecoder().decode(csvBytes);
  assert.match(csvText, /Net sales/);
  assert.match(csvText, /Test environment, not live sales/);

  const pdf = await pdfRoute.GET(new Request('http://localhost/api/admin/sales-report/pdf?period=month&month=2026-12'));
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('Cache-Control'), 'no-store');
  const pdfBytes = new Uint8Array(await pdf.arrayBuffer());
  assert.equal(String.fromCharCode(...pdfBytes.slice(0, 4)), '%PDF');

  const printed = await printPage.GET(new Request('http://localhost/admin/sales-report?period=month&month=2026-12'));
  assert.equal(printed.status, 200);
  assert.match(await printed.text(), /ticket-sheet/);
});

test('invalid branch is rejected and CSV agrees with the shared report', async () => {
  setCookie(ADMIN_TOK);
  const bad = await jsonRoute.GET(new Request('http://localhost/api/admin/sales-report?period=month&month=2026-12&branch=nowhere'));
  assert.equal(bad.status, 400);
  const report = await getSalesReport({ scope: { kind: 'all' }, period: { kind: 'month', month: '2026-12' } }, new Date('2027-01-02T12:00:00+03:00'));
  const menu = menuSchema.parse(JSON.parse(readFileSync('data/initial-menu.json', 'utf8')));
  const csv = salesReportCsv(report, menu, true);
  assert.match(csv, /Business day/);
  assert.equal(report.branchDays.length, report.days.length * report.branches.length);
});

test('PDF embeds the logo, report wording avoids SQL, and print HTML is an 80mm receipt', async () => {
  setCookie(ADMIN_TOK);
  const report = await getSalesReport({ scope: { kind: 'all' }, period: { kind: 'month', month: '2026-12' } }, new Date('2027-01-02T12:00:00+03:00'));
  assert.equal(report.refunds.basis.includes('COALESCE'), false);
  assert.equal(JSON.stringify(report).includes('COALESCE'), false);
  assert.match(report.refunds.basis, /Full refunds are counted on the refund date/);

  const pdf = await pdfRoute.GET(new Request('http://localhost/api/admin/sales-report/pdf?period=month&month=2026-12'));
  assert.equal(pdf.status, 200);
  const pdfBytes = new Uint8Array(await pdf.arrayBuffer());
  const pdfRaw = Buffer.from(pdfBytes).toString('latin1');
  assert.match(pdfRaw, /\/Subtype\s*\/Image/);
  const text = pdfText(pdfBytes);
  assert.equal(text.includes('COALESCE'), false);
  assert.match(text, /Sales summary/);
  assert.match(text, /Page 1 of/);
  assert.match(text, /Cash/);
  assert.match(text, /Card/);
  assert.match(text, /Sadad/);
  assert.equal(/\bcash:/.test(text), false);
  assert.equal(/\bcard:/.test(text), false);
  assert.equal(/\bsadad:/.test(text), false);

  const printed = await printPage.GET(new Request('http://localhost/admin/sales-report?period=month&month=2026-12'));
  const html = await printed.text();
  assert.match(html, /@page \{ size: 80mm auto/);
  assert.match(html, /\.thermal-row > :first-child \{[^}]*text-align: left/);
  assert.match(html, /\.thermal-row > :last-child \{[^}]*text-align: right/);
  assert.match(html, /font: 10\.5pt\/1\.3 Arial, Helvetica, sans-serif/);
  assert.match(html, /class="thermal-row"/);
  assert.equal(html.includes('thermal-detail'), false);
  assert.match(html, /<p class="thermal-row"><span>Cash<\/span><span>/);
});

const FORBIDDEN_OUTPUT = /Not recorded|\bN\/A\b|voided_at|refunded_at|updated_at|paid_at|created_at|customer_request|sadad_app|COALESCE|SELECT |FROM orders|·/;
const EMPTY_RECEIPT = /\b(Tax|Surcharge|Delivery charge|Table charge|Round off|Gratuity)\b/;
const SUMMARY = ['Gross sales', 'Total discounts and comps', 'Net sales'];

function assertSummaryOrder(output: string) {
  const text = output.replace(/\s+/g, ' ');
  const start = text.indexOf('Sales summary');
  const section = start >= 0 ? text.slice(start) : text;
  let cursor = -1;
  for (const label of SUMMARY) {
    const at = section.indexOf(label, cursor + 1);
    assert.ok(at > cursor, label);
    cursor = at;
  }
}

test('sales report outputs omit empty receipt rows, letter labels, and database column names', async () => {
  setCookie(ADMIN_TOK);
  const report = await getSalesReport({ scope: { kind: 'all' }, period: { kind: 'month', month: '2026-12' } }, new Date('2027-01-02T12:00:00+03:00'));
  const menu = menuSchema.parse(JSON.parse(readFileSync('data/initial-menu.json', 'utf8')));
  const csv = salesReportCsv(report, menu, true);
  const pdf = await pdfRoute.GET(new Request('http://localhost/api/admin/sales-report/pdf?period=month&month=2026-12'));
  const printed = await printPage.GET(new Request('http://localhost/admin/sales-report?period=month&month=2026-12'));
  const operations = await import('../src/app/api/admin/operations/route');
  const expand = await import('../src/app/api/admin/operations/expand/route');
  const dashboard = await operations.GET(new Request('http://localhost/api/admin/operations?period=30d'));
  const payments = await expand.GET(new Request('http://localhost/api/admin/operations/expand?view=payments&period=30d'));
  const pdfDecoded = pdfText(new Uint8Array(await pdf.arrayBuffer()));
  const html = await printed.text();
  const outputs = [csv, pdfDecoded, html, await dashboard.text(), await payments.text()];
  for (const output of outputs) {
    assert.equal(FORBIDDEN_OUTPUT.test(output), false, output.slice(0, 180));
    assert.equal(EMPTY_RECEIPT.test(output), false, output.slice(0, 180));
    assert.equal(/\b[A-G]\. /.test(output), false);
  }
  assertSummaryOrder(csv);
  assertSummaryOrder(pdfDecoded);
  assertSummaryOrder(html);
  assert.match(report.voids.basis, /Paid voids are counted on the date they were voided/);
  assert.equal('taxRecorded' in report.totals, false);
  assert.equal(report.totals.netSalesMinor, 0);
  assert.match(pdfDecoded, /Page 1 of/);
  assert.equal(dashboard.status, 200);
  assert.equal(payments.status, 200);
});

test('a full-month PDF keeps page numbers and does not split short summary sections', async () => {
  setCookie(ADMIN_TOK);
  const pdf = await pdfRoute.GET(new Request('http://localhost/api/admin/sales-report/pdf?period=month&month=2026-12'));
  const bytes = new Uint8Array(await pdf.arrayBuffer());
  const text = pdfText(bytes);
  assert.match(text, /Page 1 of \d+/);
  const summaryAt = text.indexOf('Sales summary');
  const paymentsAt = text.indexOf('Payments');
  assert.ok(summaryAt >= 0 && paymentsAt > summaryAt);
  assert.match(text, /Each business day runs from 6:00 am to 6:00 am the next day, Qatar time/);
});

const CAMEL_KEY = /\b[a-z]+[A-Z][A-Za-z0-9]*\b/;

function visibleReportText(report: { tables: { title: string; note: string | null; columns: { label: string }[]; rows: { values: Array<string | number> }[] }[] }) {
  return report.tables.flatMap((table) => [table.title, table.note ?? '', ...table.columns.map((column) => column.label), ...table.rows.flatMap((row) => row.values.map(String))]).join('\n');
}

test('populated outputs keep the same net sales and omit internal wording', async () => {
  const orderId = 'SU-00000000-0000-4000-8000-000000000901';
  await db.execute({
    sql: `INSERT INTO orders(id,branch_id,status,payment_method,paid_at,session_hash,idempotency_key,request_hash,snapshot,total_minor,currency,customer_name,customer_phone,car_plate,created_at,updated_at,order_number,print_count,order_surface,created_by,paid_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    args: [
      orderId, 'down-town', 'completed', 'cash', '2026-12-21T09:00:00.000Z', 'session', '901', 'request',
      JSON.stringify({ lines: [{ dishId: 'sushinaa-burger', name: 'Sushinaa burger', nameAr: 'برجر', quantity: 1, unitMinor: 5300, totalMinor: 5300, selection: {}, categoryName: 'New' }] }),
      5300, 'QAR', 'Guest', '55551234', 'Q901', '2026-12-21T08:50:00.000Z', '2026-12-21T09:00:00.000Z', 101100901, 0, 'staff', 'sales-admin', 'sales-admin',
    ],
  });
  await db.execute({
    sql: 'INSERT INTO order_tenders(id,order_id,kind,amount_minor,created_at,position) VALUES (?,?,?,?,?,?)',
    args: ['t-901', orderId, 'cash', 5300, '2026-12-21T09:00:00.000Z', 0],
  });
  setCookie(ADMIN_TOK);
  const report = await getSalesReport({ scope: { kind: 'all' }, period: { kind: 'month', month: '2026-12' } }, new Date('2027-01-02T12:00:00+03:00'));
  assert.equal(report.totals.netSalesMinor, 5300);
  assert.equal(report.totals.grossSalesMinor - report.totals.discountsAndCompsMinor + report.totals.legacyAdjustmentMinor, 5300);
  assert.equal(report.channels.reduce((sum, row) => sum + row.netSalesMinor, 0), 5300);
  assert.equal(report.branches.reduce((sum, row) => sum + row.netSalesMinor, 0), 5300);
  const menu = menuSchema.parse(JSON.parse(readFileSync('data/initial-menu.json', 'utf8')));
  const csv = salesReportCsv(report, menu, true);
  const pdf = await pdfRoute.GET(new Request('http://localhost/api/admin/sales-report/pdf?period=month&month=2026-12'));
  const printed = await printPage.GET(new Request('http://localhost/admin/sales-report?period=month&month=2026-12'));
  const operations = await import('../src/app/api/admin/operations/route');
  const expand = await import('../src/app/api/admin/operations/expand/route');
  const dashboard = await operations.GET(new Request('http://localhost/api/admin/operations?period=custom&from=2026-12-01&to=2026-12-31'));
  const payments = await expand.GET(new Request('http://localhost/api/admin/operations/expand?view=payments&period=custom&from=2026-12-01&to=2026-12-31'));
  const pdfDecoded = pdfText(new Uint8Array(await pdf.arrayBuffer()));
  const html = await printed.text();
  const dashboardText = await dashboard.text();
  const expandText = await payments.text();
  const dashboardBody = JSON.parse(dashboardText) as { metrics: { paidSalesMinor: number } };
  const expandBody = JSON.parse(expandText) as { totals: { netSalesMinor: number }; tables: { title: string; note: string | null; columns: { label: string }[]; rows: { values: Array<string | number> }[] }[] };
  assert.equal(dashboardBody.metrics.paidSalesMinor, 5300);
  assert.equal(expandBody.totals.netSalesMinor, 5300);
  assert.equal(FORBIDDEN_OUTPUT.test(dashboardText), false);
  assert.equal(FORBIDDEN_OUTPUT.test(expandText), false);
  assert.match(csv, /53\.00/);
  assert.match(pdfDecoded, /53\.00/);
  assert.match(html, /53\.00/);
  assert.match(csv, /Sales by order channel/);
  assert.match(csv, /Sales by item/);
  assert.match(html, /Sales summary/);
  assert.equal(html.includes('thermal-detail'), false);
  assert.match(html, /<p class="thermal-row"><span>Cash<\/span><span>53\.00 QAR<\/span><\/p>/);
  assert.equal(html.includes('>Number of payments<'), false);
  const dashboardSource = readFileSync('src/components/admin/Dashboard.tsx', 'utf8');
  assert.equal(dashboardSource.includes(' · '), false);
  assert.match(dashboardSource, /Sales by order channel/);
  assert.match(dashboardSource, /Number of sales/);
  const outputs = [csv, pdfDecoded, html, visibleReportText(report), visibleReportText(expandBody)];
  for (const output of outputs) {
    assert.equal(FORBIDDEN_OUTPUT.test(output), false, output.slice(0, 180));
    assert.equal(EMPTY_RECEIPT.test(output), false, output.slice(0, 180));
    assert.equal(/\b[A-G]\. /.test(output), false);
    assert.equal(CAMEL_KEY.test(output), false, output.match(CAMEL_KEY)?.[0]);
  }
  const branchAt = pdfDecoded.indexOf('Sales by branch');
  const channelAt = pdfDecoded.indexOf('Sales by order channel');
  assert.ok(branchAt >= 0 && channelAt > branchAt);
  assert.equal(pdfDecoded.slice(branchAt, channelAt).includes('Sales by branch (continued)'), false);
  assert.match(pdfDecoded, /Page 1 of \d+/);
  const pages = [...pdfDecoded.matchAll(/Page (\d+) of (\d+)/g)];
  assert.ok(pages.length >= 1);
  assert.equal(pages.at(-1)?.[2], String(pages.length));
});
