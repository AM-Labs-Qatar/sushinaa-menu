import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { menuSchema } from '../src/cms/schema';
import { defaultSelection, unitPrice } from '../src/ordering/price';
import { withOrderingMode } from '../src/branches/ordering-modes';

let createStaffOrder: typeof import('../src/ordering/staff-create').createStaffOrder;
let db: (typeof import('../src/cms/db'))['db'];
let dir: string;

const ctx = { actor: 'punch-staff', ip: null, userAgent: null };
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
  dir = mkdtempSync(join(tmpdir(), 'sn-staff-idem-'));
  process.env.CMS_DATABASE_URL = `file:${dir}/orders.db`;
  process.env.CMS_DATABASE_AUTH_TOKEN = '';
  process.env.CMS_ENV_GUARD = 'report';
  process.env.VERCEL = '';
  process.env.VERCEL_ENV = 'preview';
  const repository = await import('../src/ordering/checkout/repository');
  await repository.initOrders();
  ({ db } = await import('../src/cms/db'));
  ({ createStaffOrder } = await import('../src/ordering/staff-create'));
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('retry after lost response: same staff idempotency key twice gives one order and one kitchen ticket', async () => {
  const key = randomUUID().replace(/-/g, '').slice(0, 32);
  const input = {
    branchId: 'down-town' as const,
    plate: 'Q88888',
    instructions: '',
    idempotencyKey: key,
    lines: [{
      dishId: dish.id,
      selection,
      quantity: 1,
      note: '',
      expectedUnitMinor: unit,
    }],
  };
  const first = await createStaffOrder(input, menu, 1, admin, ctx, 'punch-staff', at);
  const second = await createStaffOrder(input, menu, 1, admin, ctx, 'punch-staff', at);
  assert.equal(first.id, second.id);
  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.equal(
    Number((await db.execute({
      sql: 'SELECT COUNT(*) AS n FROM orders WHERE idempotency_key=?',
      args: [key],
    })).rows[0].n),
    1,
  );
  assert.equal(
    Number((await db.execute({
      sql: "SELECT COUNT(*) AS n FROM order_outbox WHERE order_id=? AND event='order.placed'",
      args: [first.id],
    })).rows[0].n),
    1,
  );
});

test('cross-branch staff punch is refused', async () => {
  const key = randomUUID().replace(/-/g, '').slice(0, 32);
  const scoped = { kind: 'branch' as const, branchId: 'al-khor' as const };
  await assert.rejects(
    createStaffOrder({
      branchId: 'down-town',
      plate: 'Q11111',
      instructions: '',
      idempotencyKey: key,
      lines: [{ dishId: dish.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }],
    }, menu, 1, scoped, ctx, 'other-staff', at),
    (e: unknown) => e instanceof Error && e.message === 'FORBIDDEN',
  );
});
