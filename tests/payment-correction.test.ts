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
import { paymentCorrectionBody } from '../src/ordering/contracts';

const nodeRequire = createRequire(import.meta.url);
const ADMIN_TOKEN = 'paycorrect-admin-token';
const STAFF_TOKEN = 'paycorrect-staff-token';

let db: (typeof import('../src/cms/db'))['db'];
let createRoute: typeof import('../src/app/api/admin/orders/route');
let statusRoute: typeof import('../src/app/api/admin/orders/[id]/status/route');
let correctionRoute: typeof import('../src/app/api/admin/orders/[id]/payment-method/route');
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
  dir = mkdtempSync(join(tmpdir(), 'sn-paycorrect-'));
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
    ['US-paycorrect-admin', 'paycorrect-admin', ADMIN_TOKEN, 'admin', null],
    ['US-paycorrect-staff', 'paycorrect-staff', STAFF_TOKEN, 'branch_staff', 'down-town'],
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
  correctionRoute = await import('../src/app/api/admin/orders/[id]/payment-method/route');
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

function correct(id: string, body: unknown) {
  return correctionRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/payment-method`, body),
    { params: Promise.resolve({ id }) },
  );
}

async function orderRow(id: string) {
  return (await db.execute({
    sql: 'SELECT status, paid_at, total_minor, payment_method FROM orders WHERE id=?',
    args: [id],
  })).rows[0];
}

async function tenderRows(id: string) {
  return (await db.execute({
    sql: 'SELECT kind, amount_minor, card_last4 FROM order_tenders WHERE order_id=? ORDER BY kind',
    args: [id],
  })).rows.map((row) => ({
    kind: String(row.kind),
    amountMinor: Number(row.amount_minor),
    ...(typeof row.card_last4 === 'string' && row.card_last4 ? { cardLast4: row.card_last4 } : {}),
  }));
}

test('correction body requires tenders and a non-empty reason', () => {
  assert.equal(paymentCorrectionBody.safeParse({ tenders: [{ kind: 'cash', amountMinor: 1 }], reason: 'wrong till' }).success, true);
  assert.equal(paymentCorrectionBody.safeParse({ tenders: [{ kind: 'cash', amountMinor: 1 }], reason: '  ' }).success, false);
  assert.equal(paymentCorrectionBody.safeParse({ tenders: [{ kind: 'cash', amountMinor: 1 }] }).success, false);
  assert.equal(paymentCorrectionBody.safeParse({ tenders: [{ kind: 'cash', amountMinor: 1 }], reason: 'x'.repeat(201) }).success, false);
});

test('admin corrects cash to card: method and tenders rewritten, paid_at/status/total untouched, audit logged', async () => {
  const placed = await place('CORR1');
  await collectCash(placed.id);
  const before = await orderRow(placed.id);
  const response = await correct(placed.id, {
    tenders: [{ kind: 'card', amountMinor: unit, cardLast4: '1234' }],
    reason: 'customer actually paid by card',
  });
  const body = await response.json() as { ok?: boolean; code?: string };
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.deepEqual(body, { ok: true });
  const afterRow = await orderRow(placed.id);
  assert.equal(String(afterRow.payment_method), 'card');
  assert.equal(String(afterRow.paid_at), String(before.paid_at));
  assert.equal(String(afterRow.status), String(before.status));
  assert.equal(Number(afterRow.total_minor), unit);
  assert.deepEqual(await tenderRows(placed.id), [{ kind: 'card', amountMinor: unit, cardLast4: '1234' }]);
  const audit = (await db.execute({
    sql: `SELECT action, label, diff FROM audit WHERE entity_id=? AND action='order.payment_method'`,
    args: [placed.id],
  })).rows;
  assert.equal(audit.length, 1);
  assert.equal(String(audit[0].label), 'customer actually paid by card');
  const diff = JSON.parse(String(audit[0].diff));
  assert.deepEqual(diff.paymentMethod, { from: 'cash', to: 'card' });
  assert.deepEqual(diff.tenders.from, [{ kind: 'cash', amountMinor: unit }]);
  assert.deepEqual(diff.tenders.to, [{ kind: 'card', amountMinor: unit, cardLast4: '1234' }]);
  assert.equal(diff.reason, 'customer actually paid by card');
});

test('admin corrects cash to split with the tender amounts', async () => {
  const placed = await place('CORR2');
  await collectCash(placed.id);
  const cash = Math.floor(unit / 2);
  const response = await correct(placed.id, {
    tenders: [{ kind: 'cash', amountMinor: cash }, { kind: 'card', amountMinor: unit - cash, cardLast4: '1234' }],
    reason: 'part cash part card',
  });
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  const row = await orderRow(placed.id);
  assert.equal(String(row.payment_method), 'split');
  assert.deepEqual(await tenderRows(placed.id), [
    { kind: 'card', amountMinor: unit - cash, cardLast4: '1234' },
    { kind: 'cash', amountMinor: cash },
  ]);
});

test('correction with identical tender lines returns 400', async () => {
  const placed = await place('CORR3');
  await collectCash(placed.id);
  const response = await correct(placed.id, {
    tenders: [{ kind: 'cash', amountMinor: unit }],
    reason: 'no change really',
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { code: 'INVALID' });
  assert.deepEqual(await tenderRows(placed.id), [{ kind: 'cash', amountMinor: unit }]);
});

test('correction with tenders that do not sum to the total returns 400', async () => {
  const placed = await place('CORR4');
  await collectCash(placed.id);
  const response = await correct(placed.id, {
    tenders: [{ kind: 'card', amountMinor: unit - 1, cardLast4: '1234' }],
    reason: 'short by a fils',
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { code: 'INVALID_TENDER' });
});

test('correction of an unpaid order returns 409', async () => {
  const placed = await place('CORR5');
  const response = await correct(placed.id, {
    tenders: [{ kind: 'card', amountMinor: unit, cardLast4: '1234' }],
    reason: 'too early',
  });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { code: 'INVALID' });
});

test('correction of a Sadad-settled order returns 409 and leaves it alone', async () => {
  const placed = await place('CORR6');
  await collectCash(placed.id);
  await db.execute({
    sql: `UPDATE orders SET payment_method='sadad' WHERE id=?`,
    args: [placed.id],
  });
  const response = await correct(placed.id, {
    tenders: [{ kind: 'card', amountMinor: unit, cardLast4: '1234' }],
    reason: 'must not relabel Sadad',
  });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { code: 'INVALID' });
  const row = await orderRow(placed.id);
  assert.equal(String(row.payment_method), 'sadad');
  assert.deepEqual(await tenderRows(placed.id), [{ kind: 'cash', amountMinor: unit }]);
});

test('branch staff cannot correct: 403', async () => {
  const placed = await place('CORR7');
  await collectCash(placed.id);
  installStaffCookie(STAFF_TOKEN);
  try {
    const response = await correct(placed.id, {
      tenders: [{ kind: 'card', amountMinor: unit, cardLast4: '1234' }],
      reason: 'staff trying',
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { code: 'FORBIDDEN' });
  } finally {
    installStaffCookie(ADMIN_TOKEN);
  }
  const row = await orderRow(placed.id);
  assert.equal(String(row.payment_method), 'cash');
});

test('correction with a card line missing the last 4 digits returns 400', async () => {
  const placed = await place('CORR8');
  await collectCash(placed.id);
  const response = await correct(placed.id, {
    tenders: [{ kind: 'card', amountMinor: unit }],
    reason: 'no last 4',
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { code: 'INVALID_TENDER' });
  assert.deepEqual(await tenderRows(placed.id), [{ kind: 'cash', amountMinor: unit }]);
});

async function collectCard(id: string, cardLast4: string) {
  const response = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: 'completed', expected: 'preparing',
      tenders: [{ kind: 'card', amountMinor: unit, cardLast4 }],
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
}

test('admin can correct only the card last 4 digits', async () => {
  const placed = await place('CORR10');
  await collectCard(placed.id, '1234');
  const before = await orderRow(placed.id);
  const response = await correct(placed.id, {
    tenders: [{ kind: 'card', amountMinor: unit, cardLast4: '9876' }],
    reason: 'wrong last 4 keyed',
  });
  const body = await response.json() as { ok?: boolean; code?: string };
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.deepEqual(body, { ok: true });
  const afterRow = await orderRow(placed.id);
  assert.equal(String(afterRow.payment_method), 'card');
  assert.equal(String(afterRow.paid_at), String(before.paid_at));
  assert.equal(String(afterRow.status), String(before.status));
  assert.equal(Number(afterRow.total_minor), unit);
  assert.deepEqual(await tenderRows(placed.id), [{ kind: 'card', amountMinor: unit, cardLast4: '9876' }]);
  const audit = (await db.execute({
    sql: `SELECT diff FROM audit WHERE entity_id=? AND action='order.payment_method'`,
    args: [placed.id],
  })).rows;
  assert.equal(audit.length, 1);
  const diff = JSON.parse(String(audit[0].diff));
  assert.deepEqual(diff.paymentMethod, { from: 'card', to: 'card' });
  assert.deepEqual(diff.tenders.from, [{ kind: 'card', amountMinor: unit, cardLast4: '1234' }]);
  assert.deepEqual(diff.tenders.to, [{ kind: 'card', amountMinor: unit, cardLast4: '9876' }]);

  const same = await correct(placed.id, {
    tenders: [{ kind: 'card', amountMinor: unit, cardLast4: '9876' }],
    reason: 'identical last 4',
  });
  assert.equal(same.status, 400);
  assert.deepEqual(await same.json(), { code: 'INVALID' });
});

test('admin can correct only a split card last 4', async () => {
  const placed = await place('CORR11');
  await collectCash(placed.id);
  const cash = Math.floor(unit / 2);
  const toSplit = await correct(placed.id, {
    tenders: [{ kind: 'cash', amountMinor: cash }, { kind: 'card', amountMinor: unit - cash, cardLast4: '1111' }],
    reason: 'split originally',
  });
  assert.equal(toSplit.status, 200, JSON.stringify(await toSplit.json()));
  const last4 = await correct(placed.id, {
    tenders: [{ kind: 'cash', amountMinor: cash }, { kind: 'card', amountMinor: unit - cash, cardLast4: '2222' }],
    reason: 'split card last 4 typo',
  });
  assert.equal(last4.status, 200, JSON.stringify(await last4.json()));
  assert.equal(String((await orderRow(placed.id)).payment_method), 'split');
  assert.deepEqual(await tenderRows(placed.id), [
    { kind: 'card', amountMinor: unit - cash, cardLast4: '2222' },
    { kind: 'cash', amountMinor: cash },
  ]);
});

test('admin corrects cash to sadad_app and back to card atomically', async () => {
  const placed = await place('CORR9');
  await collectCash(placed.id);
  const toSadad = await correct(placed.id, {
    tenders: [{ kind: 'sadad_app', amountMinor: unit }],
    reason: 'Customer paid on Sadad POS',
  });
  assert.equal(toSadad.status, 200, JSON.stringify(await toSadad.json()));
  assert.equal(String((await orderRow(placed.id)).payment_method), 'sadad_app');
  assert.deepEqual(await tenderRows(placed.id), []);

  // No-op sadad_app -> sadad_app is rejected
  const noop = await correct(placed.id, {
    tenders: [{ kind: 'sadad_app', amountMinor: unit }],
    reason: 'same method',
  });
  assert.equal(noop.status, 400);

  const toCard = await correct(placed.id, {
    tenders: [{ kind: 'card', amountMinor: unit, cardLast4: '4242' }],
    reason: 'Actually tapped card machine',
  });
  assert.equal(toCard.status, 200, JSON.stringify(await toCard.json()));
  assert.equal(String((await orderRow(placed.id)).payment_method), 'card');
  assert.deepEqual(await tenderRows(placed.id), [{ kind: 'card', amountMinor: unit, cardLast4: '4242' }]);
});
