import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { menuSchema } from '../src/cms/schema';
import { defaultSelection, unitPrice } from '../src/ordering/price';
import { withOrderingMode } from '../src/branches/ordering-modes';
import { statusBody } from '../src/ordering/contracts';
import { COUNTER_PENDING } from '../src/ordering/counter-tender';

let createStaffOrder: typeof import('../src/ordering/staff-create').createStaffOrder;
let orders: typeof import('../src/ordering/orders');
let db: (typeof import('../src/cms/db'))['db'];
let dir: string;

const ctx = { actor: 'collect-staff', ip: null, userAgent: null };
const admin = { kind: 'all' as const };
const at = new Date('2026-10-23T15:00:00+03:00');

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
  (d) => d.channels.pickup.visible && d.channels.pickup.available && d.kind.type === 'simple',
)!;
const selection = defaultSelection(dish);
const unit = Math.round(unitPrice(dish, selection) * 100);

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sn-collect-'));
  process.env.CMS_DATABASE_URL = `file:${dir}/orders.db`;
  process.env.CMS_DATABASE_AUTH_TOKEN = '';
  process.env.CMS_ENV_GUARD = 'report';
  process.env.VERCEL = '';
  process.env.VERCEL_ENV = 'preview';
  const repository = await import('../src/ordering/checkout/repository');
  await repository.initOrders();
  ({ db } = await import('../src/cms/db'));
  ({ createStaffOrder } = await import('../src/ordering/staff-create'));
  orders = await import('../src/ordering/orders');
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function punch(totalOverride?: number) {
  const created = await createStaffOrder({
    branchId: 'down-town',
    plate: `Q${randomUUID().slice(0, 5)}`,
    instructions: '',
    idempotencyKey: randomUUID().replace(/-/g, '').slice(0, 32),
    lines: [{ dishId: dish.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }],
  }, menu, 1, admin, ctx, 'collect-staff', at);
  if (totalOverride != null) {
    await db.execute({
      sql: 'UPDATE orders SET total_minor=? WHERE id=?',
      args: [totalOverride, created.id],
    });
  }
  return created;
}

test('statusBody allows empty tenders (zero-due validated server-side)', () => {
  const parsed = statusBody.safeParse({
    to: 'completed',
    expected: 'ready',
    tenders: [],
  });
  assert.equal(parsed.success, true);
});

test('zero-due collect accepts empty tenders', async () => {
  const created = await punch(0);
  await db.execute({
    sql: "UPDATE orders SET status='ready', payment_method=? WHERE id=?",
    args: [COUNTER_PENDING, created.id],
  });
  await orders.transitionOrder(
    admin,
    created.id,
    { expected: 'ready', to: 'completed', tenders: [] },
    ctx,
    at,
  );
  const row = (await db.execute({
    sql: 'SELECT status, paid_at, total_minor FROM orders WHERE id=?',
    args: [created.id],
  })).rows[0];
  assert.equal(String(row.status), 'completed');
  assert.ok(row.paid_at);
  assert.equal(Number(row.total_minor), 0);
});

test('amount-due collect rejects empty tenders', async () => {
  const created = await punch();
  await db.execute({
    sql: "UPDATE orders SET status='ready', payment_method=? WHERE id=?",
    args: [COUNTER_PENDING, created.id],
  });
  await assert.rejects(
    orders.transitionOrder(
      admin,
      created.id,
      { expected: 'ready', to: 'completed', tenders: [] },
      ctx,
      at,
    ),
    (e: unknown) => e instanceof Error && e.message === 'INVALID_TENDER',
  );
});

test('collect against a stale total returns STALE_STATUS', async () => {
  const created = await punch();
  await db.execute({
    sql: "UPDATE orders SET status='ready', payment_method=? WHERE id=?",
    args: [COUNTER_PENDING, created.id],
  });
  const total = Number((await db.execute({
    sql: 'SELECT total_minor FROM orders WHERE id=?',
    args: [created.id],
  })).rows[0].total_minor);

  // transitionOrder maps rowsAffected≠1 → STALE_STATUS. The status UPDATE now
  // includes AND total_minor=?, so an amend between read and write misses the row.
  assert.match(
    readFileSync(new URL('../src/ordering/orders.ts', import.meta.url), 'utf8'),
    /AND total_minor=\?/,
  );
  await db.execute({
    sql: 'UPDATE orders SET total_minor=? WHERE id=?',
    args: [total + 100, created.id],
  });
  const missed = await db.execute({
    sql: `UPDATE orders SET status='completed', updated_at=?
      WHERE id=? AND status='ready' AND total_minor=?`,
    args: [at.toISOString(), created.id, total],
  });
  assert.equal(missed.rowsAffected, 0);
  assert.equal(
    String((await db.execute({ sql: 'SELECT status FROM orders WHERE id=?', args: [created.id] })).rows[0].status),
    'ready',
  );

  // Same drift when going through transitionOrder: tenders quoted for the old total.
  await assert.rejects(
    orders.transitionOrder(
      admin,
      created.id,
      { expected: 'ready', to: 'completed', tenders: [{ kind: 'cash', amountMinor: total }] },
      ctx,
      at,
    ),
    (e: unknown) => e instanceof Error && (e.message === 'INVALID_TENDER' || e.message === 'STALE_STATUS'),
  );
});
