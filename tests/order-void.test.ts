import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { menuSchema } from '../src/cms/schema';
import { defaultSelection, unitPrice } from '../src/ordering/price';
import { withOrderingMode } from '../src/branches/ordering-modes';
import { prepareTestDb } from './helpers/test-db';
import { voidOrderBody, orderQuery } from '../src/ordering/contracts';
import { operationsQuery } from '../src/ordering/operations-contracts';

const nodeRequire = createRequire(import.meta.url);
const ADMIN_TOKEN = 'void-admin-token';
const STAFF_TOKEN = 'void-staff-token';

let db: (typeof import('../src/cms/db'))['db'];
let createRoute: typeof import('../src/app/api/admin/orders/route');
let statusRoute: typeof import('../src/app/api/admin/orders/[id]/status/route');
let voidRoute: typeof import('../src/app/api/admin/orders/[id]/void/route');
let ops: typeof import('../src/ordering/operations');
let orders: typeof import('../src/ordering/orders');
let dir: string;

const baseMenu = menuSchema.parse(JSON.parse(readFileSync('data/initial-menu.json', 'utf8')));
const menu = {
  ...baseMenu,
  branches: baseMenu.branches.map((branch) =>
    branch.slug === 'down-town'
      ? { ...branch, orderingModes: withOrderingMode(branch.orderingModes ?? ['pickup'], 'staff', true) }
      : branch,
  ),
};
const dish = menu.dishes.find(
  (d) => d.channels.pickup.visible && d.channels.pickup.available && d.kind.type === 'simple' && unitPrice(d, defaultSelection(d)) > 0,
);
if (!dish) throw new Error('fixture menu has no priced simple dish');
const selection = defaultSelection(dish);
const unit = Math.round(unitPrice(dish, selection) * 100);
if (unit <= 1) throw new Error('fixture dish price too small for a split');

function installStaffCookie(token: string) {
  const headers = nodeRequire('next/headers') as { cookies: unknown };
  headers.cookies = async () => ({
    get: (name: string) => (name === 'sushinaa-admin' ? { value: token } : undefined),
  });
}

function post(url: string, body: unknown) {
  return new Request(url, {
    method: 'POST',
    headers: {
      origin: 'http://localhost',
      host: 'localhost',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sn-void-'));
  process.env.CMS_DATABASE_URL = `file:${join(dir, 'test.db')}`;
  process.env.CMS_DATABASE_AUTH_TOKEN = '';
  process.env.VERCEL = '';
  process.env.VERCEL_ENV = 'preview';
  delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  installStaffCookie(ADMIN_TOKEN);
  const repository = await import('../src/ordering/checkout/repository');
  await repository.initOrders();
  ({ db } = await import('../src/cms/db'));
  const stored = {
    ...menu,
    branches: menu.branches.map((branch) => ({
      ...branch,
      hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
    })),
  };
  await db.execute({
    sql: 'INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)',
    args: [JSON.stringify(stored)],
  });
  const now = new Date().toISOString();
  for (const [userId, username, token, role, branchId] of [
    ['US-void-admin', 'void-admin', ADMIN_TOKEN, 'admin', null],
    ['US-void-staff', 'void-staff', STAFF_TOKEN, 'branch_staff', 'down-town'],
  ] as const) {
    await db.execute({
      sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
        VALUES (?,?,?,?,?,1,NULL,?,?)`,
      args: [userId, username, 'x', role, branchId, now, now],
    });
    await db.execute({
      sql: `INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,?,?,?)`,
      args: [createHash('sha256').update(token).digest('hex'), userId, 1, Date.now() + 3_600_000, now],
    });
  }
  createRoute = await import('../src/app/api/admin/orders/route');
  statusRoute = await import('../src/app/api/admin/orders/[id]/status/route');
  voidRoute = await import('../src/app/api/admin/orders/[id]/void/route');
  ops = await import('../src/ordering/operations');
  orders = await import('../src/ordering/orders');
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function place(plate: string) {
  const response = await createRoute.POST(post('http://localhost/api/admin/orders', {
    branchId: 'down-town',
    plate,
    instructions: '',
    idempotencyKey: randomUUID().replace(/-/g, ''),
    lines: [{ dishId: dish!.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }],
  }));
  const body = await response.json() as { id?: string; totalMinor?: number; code?: string };
  assert.equal(response.status, 201, JSON.stringify(body));
  assert.equal(typeof body.id, 'string');
  assert.equal(body.totalMinor, unit);
  return { id: body.id!, totalMinor: unit };
}

async function collectCash(id: string) {
  const response = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: 'completed', expected: 'preparing',
      tenders: [{ kind: 'cash', amountMinor: unit }],
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
}

function voidIt(id: string, body: unknown) {
  return voidRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/void`, body),
    { params: Promise.resolve({ id }) },
  );
}

async function orderRow(id: string) {
  return (await db.execute({
    sql: 'SELECT status, paid_at, total_minor, payment_method, voided_at, void_reason, void_note FROM orders WHERE id=?',
    args: [id],
  })).rows[0];
}

async function tenderRows(id: string) {
  return (await db.execute({
    sql: 'SELECT kind, amount_minor FROM order_tenders WHERE order_id=? ORDER BY kind',
    args: [id],
  })).rows.map((row) => ({ kind: String(row.kind), amountMinor: Number(row.amount_minor) }));
}

async function paidSalesMinor() {
  const result = await ops.operations({ kind: 'all' }, operationsQuery.parse({ period: 'today' }), new Date());
  return result.metrics.paidSalesMinor;
}

test('void body requires a known reason, and a note for Other', () => {
  assert.equal(voidOrderBody.safeParse({ reason: 'duplicate' }).success, true);
  assert.equal(voidOrderBody.safeParse({ reason: 'other', note: 'customer charged twice' }).success, true);
  assert.equal(voidOrderBody.safeParse({ reason: 'other' }).success, false);
  assert.equal(voidOrderBody.safeParse({ reason: 'other', note: '  ' }).success, false);
  assert.equal(voidOrderBody.safeParse({ reason: 'made_up' }).success, false);
  assert.equal(voidOrderBody.safeParse({ reason: 'duplicate', note: 'x'.repeat(201) }).success, false);
});

test('admin voids a cash-paid invoice: void metadata set, money and status untouched, audit logged', async () => {
  const placed = await place('VOID1');
  await collectCash(placed.id);
  const before = await orderRow(placed.id);
  const response = await voidIt(placed.id, { reason: 'duplicate' });
  const body = await response.json() as { ok?: boolean; code?: string };
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.deepEqual(body, { ok: true });
  const afterRow = await orderRow(placed.id);
  assert.equal(typeof afterRow.voided_at, 'string');
  assert.equal(String(afterRow.void_reason), 'duplicate');
  assert.equal(afterRow.void_note, null);
  assert.equal(String(afterRow.status), String(before.status));
  assert.equal(String(afterRow.paid_at), String(before.paid_at));
  assert.equal(Number(afterRow.total_minor), unit);
  assert.equal(String(afterRow.payment_method), 'cash');
  assert.deepEqual(await tenderRows(placed.id), [{ kind: 'cash', amountMinor: unit }]);
  const audit = (await db.execute({
    sql: `SELECT action, label, diff FROM audit WHERE entity_id=? AND action='order.voided'`,
    args: [placed.id],
  })).rows;
  assert.equal(audit.length, 1);
  assert.equal(String(audit[0].label), 'duplicate');
  assert.deepEqual(JSON.parse(String(audit[0].diff)), { void: { reason: 'duplicate', note: '' } });
});

test('voided invoice leaves the live and history lists, appears in the voided view, and leaves net sales', async () => {
  const placed = await place('VOID2');
  await collectCash(placed.id);
  assert.equal(await paidSalesMinor(), unit);
  const response = await voidIt(placed.id, { reason: 'staff_error', note: 'punched twice' });
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  const all = { kind: 'all' as const };
  assert.deepEqual((await orders.listOrders(all, orderQuery.parse({ view: 'active' }))).rows.map((r) => r.id).filter((id) => id === placed.id), []);
  assert.deepEqual((await orders.listOrders(all, orderQuery.parse({ view: 'history' }))).rows.map((r) => r.id).filter((id) => id === placed.id), []);
  const voided = await orders.listOrders(all, orderQuery.parse({ view: 'voided' }));
  assert.deepEqual(voided.rows.map((r) => r.id).filter((id) => id === placed.id), [placed.id]);
  const voidedRow = voided.rows.find((r) => r.id === placed.id)!;
  assert.equal(voidedRow.voidReason, 'staff_error');
  assert.equal(voidedRow.voidNote, 'punched twice');
  assert.equal(typeof voidedRow.voidedAt, 'string');
  assert.equal(await paidSalesMinor(), 0);
});

test('voiding twice returns 409 and leaves the first void alone', async () => {
  const placed = await place('VOID3');
  await collectCash(placed.id);
  assert.equal((await voidIt(placed.id, { reason: 'duplicate' })).status, 200);
  const first = await orderRow(placed.id);
  const response = await voidIt(placed.id, { reason: 'test_order' });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { code: 'INVALID' });
  const second = await orderRow(placed.id);
  assert.equal(String(second.void_reason), String(first.void_reason));
});

test('voiding a cancelled order returns 409', async () => {
  const placed = await place('VOID4');
  const cancel = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${placed.id}/status`, {
      to: 'cancelled', expected: 'preparing', reason: 'customer_request',
    }),
    { params: Promise.resolve({ id: placed.id }) },
  );
  assert.equal(cancel.status, 200, JSON.stringify(await cancel.json()));
  const response = await voidIt(placed.id, { reason: 'duplicate' });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { code: 'INVALID' });
});

test('Sadad-paid invoice needs the refund handled first, then voids with the attestation in the audit log', async () => {
  const placed = await place('VOID5');
  await collectCash(placed.id);
  await db.execute({ sql: `UPDATE orders SET payment_method='sadad' WHERE id=?`, args: [placed.id] });
  const refused = await voidIt(placed.id, { reason: 'duplicate' });
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { code: 'REFUND_REQUIRED' });
  const response = await voidIt(placed.id, { reason: 'duplicate', refundHandled: true });
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  const audit = (await db.execute({
    sql: `SELECT diff FROM audit WHERE entity_id=? AND action='order.voided'`,
    args: [placed.id],
  })).rows;
  assert.equal(audit.length, 1);
  assert.deepEqual(JSON.parse(String(audit[0].diff)), { void: { reason: 'duplicate', note: '', refundHandled: true } });
});

test('Sadad-paid invoice already refunded voids without attestation', async () => {
  const placed = await place('VOID6');
  await collectCash(placed.id);
  await db.execute({ sql: `UPDATE orders SET payment_method='sadad', status='refunded' WHERE id=?`, args: [placed.id] });
  const response = await voidIt(placed.id, { reason: 'created_in_error' });
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
});

test('branch staff cannot void: 403', async () => {
  const placed = await place('VOID7');
  installStaffCookie(STAFF_TOKEN);
  try {
    const response = await voidIt(placed.id, { reason: 'duplicate' });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { code: 'FORBIDDEN' });
  } finally {
    installStaffCookie(ADMIN_TOKEN);
  }
  const row = await orderRow(placed.id);
  assert.equal(row.voided_at, null);
});

test('voiding an unpaid order succeeds: no money to handle', async () => {
  const placed = await place('VOID8');
  const response = await voidIt(placed.id, { reason: 'test_order' });
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  assert.equal(String((await orderRow(placed.id)).void_reason), 'test_order');
});

test('a voided order cannot change status afterwards', async () => {
  const placed = await place('VOID9');
  assert.equal((await voidIt(placed.id, { reason: 'test_order' })).status, 200);
  const response = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${placed.id}/status`, {
      to: 'ready', expected: 'preparing',
    }),
    { params: Promise.resolve({ id: placed.id }) },
  );
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { code: 'STALE_STATUS' });
  assert.equal(String((await orderRow(placed.id)).status), 'preparing');
});

test('void with Other and a note succeeds', async () => {
  const placed = await place('VOID10');
  await collectCash(placed.id);
  const response = await voidIt(placed.id, { reason: 'other', note: 'manager asked' });
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  const audit = (await db.execute({
    sql: `SELECT diff FROM audit WHERE entity_id=? AND action='order.voided'`,
    args: [placed.id],
  })).rows;
  assert.deepEqual(JSON.parse(String(audit[0].diff)), { void: { reason: 'other', note: 'manager asked' } });
});

test('a stale staff void does not burn the supervisor approval token', async () => {
  const approval = await import('../src/ordering/supervisor-approval');
  await approval.setSupervisorPin('down-town', '1234', { actor: 'void-admin', ip: null, userAgent: null });
  const placed = await place('VOID11');
  await collectCash(placed.id);

  async function issueToken() {
    installStaffCookie(STAFF_TOKEN);
    const issued = await approval.verifySupervisorPin({
      branchId: 'down-town', pin: '1234', action: 'void_completed', orderId: placed.id,
      ctx: { actor: 'void-staff', ip: '10.0.0.11', userAgent: 'test' }, ip: '10.0.0.11',
    });
    return issued.token;
  }
  const winnerToken = await issueToken();
  const loserToken = await issueToken();

  installStaffCookie(STAFF_TOKEN);
  const [first, second] = await Promise.all([
    voidIt(placed.id, { reason: 'duplicate', approvalToken: winnerToken }),
    voidIt(placed.id, { reason: 'duplicate', approvalToken: loserToken }),
  ]);
  const statuses = [first.status, second.status].sort();
  assert.deepEqual(statuses, [200, 409], `${first.status} ${second.status}`);
  const failed = first.status === 409 ? first : second;
  assert.equal((await failed.json() as { code: string }).code, 'STALE_STATUS');
  const leftover = first.status === 409 ? winnerToken : loserToken;
  const used = (await db.execute({
    sql: 'SELECT used_at FROM supervisor_approvals WHERE token_hash=?',
    args: [createHash('sha256').update(leftover).digest('hex')],
  })).rows[0];
  assert.equal(used.used_at, null);
  await approval.consumeSupervisorApproval({
    token: leftover, action: 'void_completed', orderId: placed.id, branchId: 'down-town', actor: 'void-staff',
  });
});
