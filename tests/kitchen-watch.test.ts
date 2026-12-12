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

const nodeRequire = createRequire(import.meta.url);
const ADMIN_TOKEN = 'kitchen-watch-admin';

let db: (typeof import('../src/cms/db'))['db'];
let createRoute: typeof import('../src/app/api/admin/orders/route');
let kitchenWatch: typeof import('../src/ordering/kitchen-watch');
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
)!;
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
    headers: { origin: 'http://localhost', host: 'localhost', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sn-kitchen-watch-'));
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
  await db.execute({ sql: 'INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)', args: [JSON.stringify(stored)] });
  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
      VALUES (?,?,?,?,?,1,NULL,?,?)`,
    args: ['US-kw-admin', 'kw-admin', 'x', 'admin', null, now, now],
  });
  await db.execute({
    sql: `INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,?,?,?)`,
    args: [createHash('sha256').update(ADMIN_TOKEN).digest('hex'), 'US-kw-admin', 1, Date.now() + 3_600_000, now],
  });
  createRoute = await import('../src/app/api/admin/orders/route');
  kitchenWatch = await import('../src/ordering/kitchen-watch');
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('kitchen activity signal changes when a staff order is punched', async () => {
  assert.ok(kitchenWatch.KITCHEN_WATCH_MS <= 500);
  const before = await kitchenWatch.kitchenActivitySignal({ kind: 'branch', branchId: 'down-town' });
  installStaffCookie(ADMIN_TOKEN);
  const response = await createRoute.POST(post('http://localhost/api/admin/orders', {
    branchId: 'down-town',
    plate: 'WATCH1',
    instructions: '',
    idempotencyKey: randomUUID().replace(/-/g, ''),
    lines: [{ dishId: dish.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }],
  }));
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
  const after = await kitchenWatch.kitchenActivitySignal({ kind: 'branch', branchId: 'down-town' });
  assert.notEqual(after, before);
});

async function punch(plate: string) {
  installStaffCookie(ADMIN_TOKEN);
  const response = await createRoute.POST(post('http://localhost/api/admin/orders', {
    branchId: 'down-town',
    plate,
    instructions: '',
    idempotencyKey: randomUUID().replace(/-/g, ''),
    lines: [{ dishId: dish.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }],
  }));
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
  return (await response.json() as { id: string }).id;
}

const ctx = { actor: 'kw-admin', ip: '127.0.0.1', userAgent: 'test' };
const downtown = { kind: 'branch', branchId: 'down-town' } as const;

test('kitchen activity signal changes when another device changes an order status', async () => {
  const { transitionOrder } = await import('../src/ordering/orders');
  const id = await punch('WATCH2');
  const before = await kitchenWatch.kitchenActivitySignal(downtown);
  await transitionOrder({ kind: 'all' }, id, { expected: 'preparing', to: 'ready' }, ctx, new Date(Date.now() + 5_000), 'admin');
  assert.notEqual(await kitchenWatch.kitchenActivitySignal(downtown), before);
});

test('kitchen activity signal changes when another device voids an order', async () => {
  const { voidOrder } = await import('../src/ordering/order-void');
  const id = await punch('WATCH3');
  const before = await kitchenWatch.kitchenActivitySignal(downtown);
  await voidOrder({ kind: 'all' }, id, { reason: 'test_order' }, ctx, 'admin');
  assert.notEqual(await kitchenWatch.kitchenActivitySignal(downtown), before);
});
