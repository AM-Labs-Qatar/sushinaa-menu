import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { prepareTestDb } from './helpers/test-db';

const nodeRequire = createRequire(import.meta.url);
const ADMIN_TOK = 'history-admin-tok';
const STAFF_TOK = 'history-staff-tok';

let db: typeof import('../src/cms/db')['db'];
let listRoute: typeof import('../src/app/api/admin/orders/route');
let exportRoute: typeof import('../src/app/api/admin/orders/export/route');
let dir: string;

const id = (n: number) => `SU-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (day: string, time = '12:00') => new Date(`${day}T${time}:00+03:00`).toISOString();

function setCookie(token: string | null) {
  const headers = nodeRequire('next/headers') as { cookies: unknown };
  headers.cookies = async () => ({
    get: (name: string) => (name === 'sushinaa-admin' && token ? { value: token } : undefined),
  });
}

async function insertClosed(n: number, branch: string, closedAt: string) {
  await db.execute({
    sql: `INSERT INTO orders(id,branch_id,status,payment_method,paid_at,session_hash,idempotency_key,request_hash,snapshot,total_minor,currency,customer_name,customer_phone,car_plate,created_at,updated_at,order_number,print_count)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    args: [id(n), branch, 'completed', 'sadad', closedAt, 'session', String(n), 'request', JSON.stringify({ lines: [] }), 1000, 'QAR', `Guest ${n}`, '55551234', `Q${n}`, closedAt, closedAt, 101100000 + n, 0],
  });
  await db.execute({
    sql: "INSERT INTO audit(at,action,entity_type,entity_id,diff) VALUES (?,'order.status','order',?,?)",
    args: [closedAt, id(n), JSON.stringify({ status: { from: 'ready', to: 'completed' } })],
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sn-history-range-'));
  process.env.CMS_DATABASE_URL = `file:${dir}/menu.db`;
  process.env.VERCEL = '';
  process.env.VERCEL_ENV = '';
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  ({ db } = await import('../src/cms/db'));
  const repo = await import('../src/ordering/checkout/repository');
  await repo.initOrders();
  listRoute = await import('../src/app/api/admin/orders/route');
  exportRoute = await import('../src/app/api/admin/orders/export/route');
  const now = new Date().toISOString();
  const expires = Date.now() + 3600_000;
  for (const [staffId, username, role, branch, tok] of [
    [randomUUID(), 'history-admin', 'admin', null, ADMIN_TOK],
    [randomUUID(), 'history-staff', 'branch_staff', 'down-town', STAFF_TOK],
  ] as const) {
    await db.execute({
      sql: 'INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,created_at,updated_at) VALUES (?,?,?,?,?,1,?,?)',
      args: [staffId, username, 'hash', role, branch, now, now],
    });
    await db.execute({
      sql: 'INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,1,?,?)',
      args: [createHash('sha256').update(tok).digest('hex'), staffId, expires, now],
    });
  }
  await insertClosed(1, 'down-town', at('2026-06-15'));
  await insertClosed(2, 'al-thumama', at('2026-06-16'));
  await insertClosed(3, 'down-town', at('2026-01-02'));
  for (let n = 10; n < 40; n++) await insertClosed(n, 'down-town', at('2026-11-05', `${String(10 + (n % 10)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`));
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('history list and export accept a full past month and a range longer than 92 days', async () => {
  setCookie(ADMIN_TOK);
  const month = await listRoute.GET(new Request('http://localhost/api/admin/orders?view=history&from=2026-06-01&to=2026-06-30'));
  assert.equal(month.status, 200);
  const monthBody = await month.json() as { rows: { id: string }[] };
  assert.deepEqual(monthBody.rows.map((row) => row.id).sort(), [id(1), id(2)].sort());

  const wide = await listRoute.GET(new Request('http://localhost/api/admin/orders?view=history&from=2026-01-01&to=2026-06-30'));
  assert.equal(wide.status, 200);
  const wideBody = await wide.json() as { rows: { id: string }[] };
  assert.ok(wideBody.rows.some((row) => row.id === id(3)));
  assert.ok(wideBody.rows.some((row) => row.id === id(1)));

  const exported = await exportRoute.GET(new Request('http://localhost/api/admin/orders/export?view=history&from=2026-01-01&to=2026-06-30'));
  assert.equal(exported.status, 200);
  const csv = await exported.text();
  assert.match(csv, /101100003/);
  assert.match(csv, /101100001/);
  assert.equal(exported.headers.get('cache-control'), 'no-store');
});

test('history pagination continues past the first page and staff stay on their branch', async () => {
  setCookie(ADMIN_TOK);
  const first = await listRoute.GET(new Request('http://localhost/api/admin/orders?view=history&from=2026-11-05&to=2026-11-05&limit=25&page=1'));
  const firstBody = await first.json() as { rows: { id: string }[]; more: boolean };
  assert.equal(firstBody.rows.length, 25);
  assert.equal(firstBody.more, true);
  const second = await listRoute.GET(new Request('http://localhost/api/admin/orders?view=history&from=2026-11-05&to=2026-11-05&limit=25&page=2'));
  const secondBody = await second.json() as { rows: { id: string }[]; more: boolean };
  assert.equal(secondBody.rows.length, 5);
  assert.equal(secondBody.more, false);
  const ids = new Set([...firstBody.rows, ...secondBody.rows].map((row) => row.id));
  assert.equal(ids.size, 30);

  setCookie(STAFF_TOK);
  const staff = await listRoute.GET(new Request('http://localhost/api/admin/orders?view=history&from=2026-06-01&to=2026-06-30'));
  const staffBody = await staff.json() as { rows: { id: string }[] };
  assert.deepEqual(staffBody.rows.map((row) => row.id), [id(1)]);
  const staffExport = await exportRoute.GET(new Request('http://localhost/api/admin/orders/export?view=history&from=2026-06-01&to=2026-06-30'));
  const staffCsv = await staffExport.text();
  assert.match(staffCsv, /101100001/);
  assert.equal(staffCsv.includes('101100002'), false);

  setCookie(null);
  assert.equal((await listRoute.GET(new Request('http://localhost/api/admin/orders?view=history&from=2026-06-01&to=2026-06-30'))).status, 401);
  assert.equal((await exportRoute.GET(new Request('http://localhost/api/admin/orders/export?view=history&from=2026-06-01&to=2026-06-30'))).status, 401);
});

test('history export streams more than 10,000 rows without truncating', async () => {
  const start = 1000;
  const total = 10001;
  for (let offset = 0; offset < total; offset += 200) {
    const statements = [];
    for (let i = 0; i < 200 && offset + i < total; i++) {
      const n = start + offset + i;
      const closedAt = at('2025-03-10', '12:00');
      statements.push({
        sql: `INSERT INTO orders(id,branch_id,status,payment_method,paid_at,session_hash,idempotency_key,request_hash,snapshot,total_minor,currency,customer_name,customer_phone,car_plate,created_at,updated_at,order_number,print_count)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        args: [id(n), 'down-town', 'completed', 'sadad', closedAt, 'session', String(n), 'request', '{"lines":[]}', 1000, 'QAR', 'Bulk', '55551234', 'QBULK', closedAt, closedAt, 202100000 + n, 0],
      });
    }
    await db.batch(statements, 'write');
  }
  setCookie(ADMIN_TOK);
  const exported = await exportRoute.GET(new Request('http://localhost/api/admin/orders/export?view=history&from=2025-03-01&to=2025-03-31'));
  assert.equal(exported.status, 200);
  const csv = await exported.text();
  const lines = csv.trimEnd().split(/\r?\n/);
  assert.equal(lines.length, total + 1);
});

test('history and voided date filters can use the stored timestamp indexes', async () => {
  const history = await db.execute({
    sql: 'EXPLAIN QUERY PLAN SELECT id FROM orders WHERE branch_id=? AND history_at>=? AND history_at<? ORDER BY history_at DESC, order_number DESC, id DESC',
    args: ['down-town', at('2026-06-01'), at('2026-07-01')],
  });
  const historyPlan = history.rows.map((row) => String(row.detail)).join(' | ');
  assert.match(historyPlan, /orders_branch_history_at/);
  const all = await db.execute({
    sql: 'EXPLAIN QUERY PLAN SELECT id FROM orders WHERE history_at>=? AND history_at<? ORDER BY history_at DESC, order_number DESC, id DESC',
    args: [at('2026-06-01'), at('2026-07-01')],
  });
  assert.match(all.rows.map((row) => String(row.detail)).join(' | '), /orders_history_at/);
  const voided = await db.execute({
    sql: 'EXPLAIN QUERY PLAN SELECT id FROM orders WHERE branch_id=? AND voided_at>=? AND voided_at<?',
    args: ['down-town', at('2026-06-01'), at('2026-07-01')],
  });
  assert.match(voided.rows.map((row) => String(row.detail)).join(' | '), /orders_branch_voided_at/);
});

test('reversed history dates are rejected', async () => {
  setCookie(ADMIN_TOK);
  const response = await listRoute.GET(new Request('http://localhost/api/admin/orders?view=history&from=2026-06-30&to=2026-06-01'));
  assert.equal(response.status, 400);
});
