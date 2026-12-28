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
import { settlementReceiptModel } from '../src/ordering/settlement-receipt';

const nodeRequire = createRequire(import.meta.url);
const ADMIN_TOKEN = 'cashier-admin-token';
const STAFF_TOKEN = 'cashier-staff-token';

let db: (typeof import('../src/cms/db'))['db'];
let pinRoute: typeof import('../src/app/api/admin/staff/[id]/pin/route');
let switchRoute: typeof import('../src/app/api/admin/cashier-switch/route');
let createRoute: typeof import('../src/app/api/admin/orders/route');
let statusRoute: typeof import('../src/app/api/admin/orders/[id]/status/route');
let verifyRoute: typeof import('../src/app/api/admin/supervisor-pin/verify/route');
let voidRoute: typeof import('../src/app/api/admin/orders/[id]/void/route');
let staffFromToken: (typeof import('../src/cms/auth'))['staffFromToken'];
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
  dir = mkdtempSync(join(tmpdir(), 'sn-cashier-'));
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
  await db.execute({
    sql: 'INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)',
    args: [JSON.stringify({
      ...menu,
      branches: menu.branches.map((branch) => ({
        ...branch,
        hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
      })),
    })],
  });
  const now = new Date().toISOString();
  for (const [userId, username, token, role, branchId] of [
    ['US-cashier-admin', 'cashier-admin', ADMIN_TOKEN, 'admin', null],
    ['US-cashier-staff', 'cashier-staff', STAFF_TOKEN, 'branch_staff', 'down-town'],
    ['US-cashier-two', 'cashier-two', 'unused-two', 'branch_staff', 'down-town'],
  ] as const) {
    await db.execute({
      sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
        VALUES (?,?,?,?,?,1,NULL,?,?)`,
      args: [userId, username, 'x', role, branchId, now, now],
    });
    if (token !== 'unused-two') {
      await db.execute({
        sql: `INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,?,?,?)`,
        args: [createHash('sha256').update(token).digest('hex'), userId, 1, Date.now() + 3_600_000, now],
      });
    }
    if (role === 'branch_staff') {
      await db.execute({
        sql: 'INSERT INTO staff_user_branches (user_id, branch_id) VALUES (?,?)',
        args: [userId, 'down-town'],
      });
    }
  }
  pinRoute = await import('../src/app/api/admin/staff/[id]/pin/route');
  switchRoute = await import('../src/app/api/admin/cashier-switch/route');
  createRoute = await import('../src/app/api/admin/orders/route');
  statusRoute = await import('../src/app/api/admin/orders/[id]/status/route');
  verifyRoute = await import('../src/app/api/admin/supervisor-pin/verify/route');
  voidRoute = await import('../src/app/api/admin/orders/[id]/void/route');
  ({ staffFromToken } = await import('../src/cms/auth'));
  const approval = await import('../src/ordering/supervisor-approval');
  await approval.setSupervisorPin('down-town', '1234', { actor: 'cashier-admin', ip: null, userAgent: null });
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('cashier PINs are stored hashed and a switch keeps the 8h device session', async () => {
  installStaffCookie(ADMIN_TOKEN);
  const set = await pinRoute.POST(
    post('http://localhost/api/admin/staff/US-cashier-two/pin', { pin: '2468' }),
    { params: Promise.resolve({ id: 'US-cashier-two' }) },
  );
  assert.equal(set.status, 200, JSON.stringify(await set.json()));
  const stored = (await db.execute({ sql: 'SELECT pin_hash FROM staff_users WHERE id=?', args: ['US-cashier-two'] })).rows[0];
  assert.equal(typeof stored.pin_hash, 'string');
  assert.match(String(stored.pin_hash), /^scrypt\$/);
  assert.equal(String(stored.pin_hash).includes('2468'), false);

  const before = (await db.execute({
    sql: 'SELECT token_hash, expires, active_cashier FROM staff_sessions WHERE user_id=?',
    args: ['US-cashier-admin'],
  })).rows[0];
  installStaffCookie(ADMIN_TOKEN);
  const switched = await switchRoute.POST(post('http://localhost/api/admin/cashier-switch', { username: 'cashier-two', pin: '2468' }));
  assert.equal(switched.status, 200, JSON.stringify(await switched.json()));
  const after = (await db.execute({
    sql: 'SELECT token_hash, expires, active_cashier FROM staff_sessions WHERE user_id=?',
    args: ['US-cashier-admin'],
  })).rows[0];
  assert.equal(String(after.token_hash), String(before.token_hash));
  assert.equal(Number(after.expires), Number(before.expires));
  assert.equal(String(after.active_cashier), 'cashier-two');
  const principal = await staffFromToken(ADMIN_TOKEN);
  assert.equal(principal?.username, 'cashier-admin');
  assert.equal(principal?.cashier, 'cashier-two');

  const wrong = await switchRoute.POST(post('http://localhost/api/admin/cashier-switch', { username: 'cashier-two', pin: '0000' }));
  assert.equal(wrong.status, 403);
});

test('settlement records the active cashier and the receipt credits the payer', async () => {
  installStaffCookie(ADMIN_TOKEN);
  await switchRoute.POST(post('http://localhost/api/admin/cashier-switch', { username: 'cashier-two', pin: '2468' }));
  const placed = await createRoute.POST(post('http://localhost/api/admin/orders', {
    branchId: 'down-town',
    plate: 'PIN1',
    instructions: '',
    idempotencyKey: randomUUID().replace(/-/g, ''),
    lines: [{ dishId: dish!.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }],
  }));
  const body = await placed.json() as { id?: string };
  assert.equal(placed.status, 201, JSON.stringify(body));
  const id = body.id!;
  const collect = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: 'completed', expected: 'preparing', tenders: [{ kind: 'cash', amountMinor: unit }],
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(collect.status, 200, JSON.stringify(await collect.json()));
  const row = (await db.execute({ sql: 'SELECT created_by, paid_by, snapshot, total_minor, payment_method, paid_at, created_at, updated_at, car_plate, customer_phone, branch_id, order_number, id FROM orders WHERE id=?', args: [id] })).rows[0];
  assert.equal(String(row.paid_by), 'cashier-two');
  const audit = (await db.execute({
    sql: `SELECT actor, diff FROM audit WHERE entity_id=? AND action='order.status' ORDER BY id DESC LIMIT 1`,
    args: [id],
  })).rows[0];
  assert.equal(String(audit.actor), 'cashier-two');
  assert.equal(JSON.parse(String(audit.diff)).paidBy, 'cashier-two');
  const paid = settlementReceiptModel(row, [], [{ kind: 'cash', amountMinor: unit }]);
  assert.equal(paid.cashier, 'cashier-two');
  const historical = settlementReceiptModel({ ...row, paid_by: null, created_by: 'cashier-admin' }, [], [{ kind: 'cash', amountMinor: unit }]);
  assert.equal(historical.cashier, 'cashier-admin');
});

async function issueStaffToken(action: string, orderId: string) {
  installStaffCookie(STAFF_TOKEN);
  const response = await verifyRoute.POST(post('http://localhost/api/admin/supervisor-pin/verify', {
    branchId: 'down-town', pin: '1234', action, orderId,
  }));
  const body = await response.json() as { token?: string; code?: string };
  assert.equal(response.status, 200, JSON.stringify(body));
  return body.token!;
}

test('branch staff can cancel and refund with a supervisor PIN after a cashier switch', async () => {
  installStaffCookie(ADMIN_TOKEN);
  const set = await pinRoute.POST(
    post('http://localhost/api/admin/staff/US-cashier-two/pin', { pin: '2468' }),
    { params: Promise.resolve({ id: 'US-cashier-two' }) },
  );
  assert.equal(set.status, 200, JSON.stringify(await set.json()));

  installStaffCookie(STAFF_TOKEN);
  const switched = await switchRoute.POST(post('http://localhost/api/admin/cashier-switch', { username: 'cashier-two', pin: '2468' }));
  assert.equal(switched.status, 200, JSON.stringify(await switched.json()));
  const principal = await staffFromToken(STAFF_TOKEN);
  assert.equal(principal?.username, 'cashier-staff');
  assert.equal(principal?.cashier, 'cashier-two');

  installStaffCookie(STAFF_TOKEN);
  const cancelPlace = await createRoute.POST(post('http://localhost/api/admin/orders', {
    branchId: 'down-town',
    plate: 'PIN2',
    instructions: '',
    idempotencyKey: randomUUID().replace(/-/g, ''),
    lines: [{ dishId: dish!.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }],
  }));
  const cancelBody = await cancelPlace.json() as { id?: string };
  assert.equal(cancelPlace.status, 201, JSON.stringify(cancelBody));
  const cancelId = cancelBody.id!;
  const cancelToken = await issueStaffToken('cancel', cancelId);
  installStaffCookie(STAFF_TOKEN);
  const cancelled = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${cancelId}/status`, {
      to: 'cancelled', expected: 'preparing', reason: 'customer_request', approvalToken: cancelToken,
    }),
    { params: Promise.resolve({ id: cancelId }) },
  );
  assert.equal(cancelled.status, 200, JSON.stringify(await cancelled.json()));
  const cancelRow = (await db.execute({ sql: 'SELECT status FROM orders WHERE id=?', args: [cancelId] })).rows[0];
  assert.equal(String(cancelRow.status), 'cancelled');
  const cancelAudit = (await db.execute({
    sql: `SELECT actor FROM audit WHERE entity_id=? AND action='order.status' ORDER BY id DESC LIMIT 1`,
    args: [cancelId],
  })).rows[0];
  assert.equal(String(cancelAudit.actor), 'cashier-two');

  installStaffCookie(STAFF_TOKEN);
  const refundPlace = await createRoute.POST(post('http://localhost/api/admin/orders', {
    branchId: 'down-town',
    plate: 'PIN3',
    instructions: '',
    idempotencyKey: randomUUID().replace(/-/g, ''),
    lines: [{ dishId: dish!.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }],
  }));
  const refundBody = await refundPlace.json() as { id?: string };
  assert.equal(refundPlace.status, 201, JSON.stringify(refundBody));
  const refundId = refundBody.id!;
  const collect = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${refundId}/status`, {
      to: 'completed', expected: 'preparing', tenders: [{ kind: 'cash', amountMinor: unit }],
    }),
    { params: Promise.resolve({ id: refundId }) },
  );
  assert.equal(collect.status, 200, JSON.stringify(await collect.json()));
  const paid = (await db.execute({ sql: 'SELECT paid_by FROM orders WHERE id=?', args: [refundId] })).rows[0];
  assert.equal(String(paid.paid_by), 'cashier-two');

  const refundToken = await issueStaffToken('refund', refundId);
  installStaffCookie(STAFF_TOKEN);
  const refunded = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${refundId}/status`, {
      to: 'refunded', expected: 'completed', reason: 'customer_request', approvalToken: refundToken,
    }),
    { params: Promise.resolve({ id: refundId }) },
  );
  assert.equal(refunded.status, 200, JSON.stringify(await refunded.json()));
  const refundRow = (await db.execute({ sql: 'SELECT status, paid_by FROM orders WHERE id=?', args: [refundId] })).rows[0];
  assert.equal(String(refundRow.status), 'refunded');
  assert.equal(String(refundRow.paid_by), 'cashier-two');
  const refundAudit = (await db.execute({
    sql: `SELECT actor FROM audit WHERE entity_id=? AND action='order.status' ORDER BY id DESC LIMIT 1`,
    args: [refundId],
  })).rows[0];
  assert.equal(String(refundAudit.actor), 'cashier-two');
});

test('a staff void that fails validation keeps the supervisor approval, and the void is logged under the cashier', async () => {
  installStaffCookie(STAFF_TOKEN);
  const switched = await switchRoute.POST(post('http://localhost/api/admin/cashier-switch', { username: 'cashier-two', pin: '2468' }));
  assert.equal(switched.status, 200, JSON.stringify(await switched.json()));
  const placed = await createRoute.POST(post('http://localhost/api/admin/orders', {
    branchId: 'down-town',
    plate: 'PIN4',
    instructions: '',
    idempotencyKey: randomUUID().replace(/-/g, ''),
    lines: [{ dishId: dish!.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }],
  }));
  const { id } = await placed.json() as { id: string };
  const collect = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: 'completed', expected: 'preparing', tenders: [{ kind: 'cash', amountMinor: unit }],
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(collect.status, 200, JSON.stringify(await collect.json()));
  // A website Sadad payment needs the refund attestation before any void.
  await db.execute({ sql: "UPDATE orders SET payment_method='sadad' WHERE id=?", args: [id] });
  const token = await issueStaffToken('void_completed', id);

  installStaffCookie(STAFF_TOKEN);
  const refused = await voidRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/void`, { reason: 'staff_error', approvalToken: token }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(refused.status, 409);
  assert.equal((await refused.json() as { code: string }).code, 'REFUND_REQUIRED');

  installStaffCookie(STAFF_TOKEN);
  const voided = await voidRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/void`, { reason: 'staff_error', refundHandled: true, approvalToken: token }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(voided.status, 200, JSON.stringify(await voided.json()));
  const audit = (await db.execute({
    sql: `SELECT actor FROM audit WHERE entity_id=? AND action='order.voided'`,
    args: [id],
  })).rows[0];
  assert.equal(String(audit.actor), 'cashier-two');
});

test('the cashier PIN locks one account after 5 wrong tries in 15 minutes, even for the right PIN', async () => {
  installStaffCookie(ADMIN_TOKEN);
  for (const [userId, pin] of [['US-cashier-two', '2468'], ['US-cashier-staff', '1357']] as const) {
    const set = await pinRoute.POST(
      post(`http://localhost/api/admin/staff/${userId}/pin`, { pin }),
      { params: Promise.resolve({ id: userId }) },
    );
    assert.equal(set.status, 200, JSON.stringify(await set.json()));
  }
  const attempt = async (username: string, pin: string) => {
    installStaffCookie(ADMIN_TOKEN);
    const response = await switchRoute.POST(post('http://localhost/api/admin/cashier-switch', { username, pin }));
    return { status: response.status, code: (await response.json() as { code?: string }).code };
  };

  for (let i = 0; i < 4; i++) assert.equal((await attempt('cashier-two', '0000')).status, 403);
  assert.equal((await attempt('cashier-two', '2468')).status, 200, 'a success under the limit clears the count');

  for (let i = 0; i < 5; i++) assert.equal((await attempt('cashier-two', '0000')).status, 403);
  assert.deepEqual(await attempt('cashier-two', '2468'), { status: 429, code: 'PIN_LOCKED' });
  assert.equal((await staffFromToken(ADMIN_TOKEN))?.cashier, 'cashier-two');

  assert.equal((await attempt('cashier-staff', '1357')).status, 200, 'another account on the same device is not locked');
  assert.equal((await staffFromToken(ADMIN_TOKEN))?.cashier, 'cashier-staff');
});

test('concurrent wrong cashier PINs cannot bypass the 5-failure lock', async () => {
  installStaffCookie(ADMIN_TOKEN);
  const set = await pinRoute.POST(
    post('http://localhost/api/admin/staff/US-cashier-two/pin', { pin: '2468' }),
    { params: Promise.resolve({ id: 'US-cashier-two' }) },
  );
  assert.equal(set.status, 200, JSON.stringify(await set.json()));
  await db.execute({ sql: 'DELETE FROM login_attempts WHERE key=?', args: ['cashier-pin:cashier-two'] });

  const attempts = await Promise.all(Array.from({ length: 8 }, async () => {
    installStaffCookie(ADMIN_TOKEN);
    const response = await switchRoute.POST(post('http://localhost/api/admin/cashier-switch', { username: 'cashier-two', pin: '0000' }));
    return { status: response.status, code: (await response.json() as { code?: string }).code };
  }));
  const refused = attempts.filter((row) => row.status === 403);
  const locked = attempts.filter((row) => row.status === 429 && row.code === 'PIN_LOCKED');
  assert.equal(refused.length, 5, JSON.stringify(attempts));
  assert.equal(locked.length, 3, JSON.stringify(attempts));
  const failures = Number((await db.execute({
    sql: 'SELECT failures FROM login_attempts WHERE key=?',
    args: ['cashier-pin:cashier-two'],
  })).rows[0]?.failures ?? 0);
  assert.equal(failures, 5);

  installStaffCookie(ADMIN_TOKEN);
  const right = await switchRoute.POST(post('http://localhost/api/admin/cashier-switch', { username: 'cashier-two', pin: '2468' }));
  assert.equal(right.status, 429);
  assert.equal((await right.json() as { code?: string }).code, 'PIN_LOCKED');
});
