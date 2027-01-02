import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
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
  assert.match(csvText, /G\. Final sales \(QAR\)/);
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
