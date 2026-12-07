import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareTestDb } from './helpers/test-db';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { menuSchema } from '../src/cms/schema';
import { defaultSelection, unitPrice } from '../src/ordering/price';
import { withOrderingMode } from '../src/branches/ordering-modes';

const nodeRequire = createRequire(import.meta.url);
const STAFF_TOK = 'shift-staff-tok';
const ADMIN_TOK = 'shift-admin-tok';

let db: (typeof import('../src/cms/db'))['db'];
let initDb: (typeof import('../src/cms/db'))['initDb'];
let createStaffOrder: (typeof import('../src/ordering/staff-create'))['createStaffOrder'];
let transitionOrder: (typeof import('../src/ordering/orders'))['transitionOrder'];
let voidOrder: (typeof import('../src/ordering/order-void'))['voidOrder'];
let openShift: (typeof import('../src/ordering/shifts'))['openShift'];
let closeShift: (typeof import('../src/ordering/shifts'))['closeShift'];
let getShiftState: (typeof import('../src/ordering/shifts'))['getShiftState'];
let listClosedShifts: (typeof import('../src/ordering/shifts'))['listClosedShifts'];
let getClosedShift: (typeof import('../src/ordering/shifts'))['getClosedShift'];
let opsRoute: typeof import('../src/app/api/admin/operations/route');
let shiftsRoute: typeof import('../src/app/api/admin/shifts/route');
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
const ctx = { actor: 'cashier1', ip: '127.0.0.1', userAgent: 'test' };
const dtScope = { kind: 'branch' as const, branchId: 'down-town' as const };

function setCookie(token: string) {
  const headers = nodeRequire('next/headers') as { cookies: unknown };
  headers.cookies = async () => ({
    get: (name: string) => (name === 'sushinaa-admin' ? { value: token } : undefined),
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sushinaa-shifts-'));
  process.env.CMS_DATABASE_URL = `file:${dir}/test.db`;
  process.env.CMS_DATABASE_AUTH_TOKEN = '';
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  ({ db, initDb } = await import('../src/cms/db'));
  ({ createStaffOrder } = await import('../src/ordering/staff-create'));
  ({ transitionOrder } = await import('../src/ordering/orders'));
  ({ voidOrder } = await import('../src/ordering/order-void'));
  ({ openShift, closeShift, getShiftState, listClosedShifts, getClosedShift } = await import('../src/ordering/shifts'));
  opsRoute = await import('../src/app/api/admin/operations/route');
  shiftsRoute = await import('../src/app/api/admin/shifts/route');
  await initDb();
  await db.execute({
    sql: 'INSERT OR REPLACE INTO menu (id, revision, content) VALUES (1, 1, ?)',
    args: [JSON.stringify(menu)],
  });
  const now = new Date().toISOString();
  const expires = Date.now() + 3600_000;
  for (const [id, username, role, branch, tok] of [
    [randomUUID(), 'shift-admin', 'admin', null, ADMIN_TOK],
    [randomUUID(), 'shift-staff', 'branch_staff', 'down-town', STAFF_TOK],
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
  rmSync(dir, { recursive: true, force: true });
});

test('shift opens once per branch, freezes figures at close, and prefills next opening float', async () => {
  const t0 = new Date('2026-10-23T12:00:00Z');
  const shift = await openShift(dtScope, { branchId: 'down-town', openingFloatMinor: 50000 }, ctx, t0);
  assert.equal(shift.status, 'open');

  // Cannot open a second shift while one is open for the same branch
  await assert.rejects(
    () => openShift(dtScope, { branchId: 'down-town', openingFloatMinor: 10000 }, ctx, new Date(t0.getTime() + 1000)),
    /SHIFT_ALREADY_OPEN/,
  );

  // Punch and collect one cash order and one card order inside the shift window
  const oCash = await createStaffOrder(
    { branchId: 'down-town', plate: 'Q10001', phone: '', instructions: '', couponCode: '', idempotencyKey: 'sh-1', lines: [{ dishId: dish!.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }] },
    menu, 1, dtScope, ctx, 'cashier1', new Date('2026-10-23T12:05:00Z'),
  );
  await transitionOrder(dtScope, oCash.id, { expected: 'preparing', to: 'completed', tenders: [{ kind: 'cash', amountMinor: unit }] }, ctx, new Date('2026-10-23T12:06:00Z'), 'branch_staff');

  const oCard = await createStaffOrder(
    { branchId: 'down-town', plate: 'Q10002', phone: '', instructions: '', couponCode: '', idempotencyKey: 'sh-2', lines: [{ dishId: dish!.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }] },
    menu, 1, dtScope, ctx, 'cashier1', new Date('2026-10-23T12:10:00Z'),
  );
  await transitionOrder(dtScope, oCard.id, { expected: 'preparing', to: 'completed', tenders: [{ kind: 'card', amountMinor: unit, cardLast4: '4242' }] }, ctx, new Date('2026-10-23T12:11:00Z'), 'branch_staff');

  // Blind close: getShiftState and GET /api/admin/shifts hide live sales & expected cash before closing
  const state = await getShiftState(dtScope, 'down-town', new Date('2026-10-23T12:15:00Z'));
  assert.equal('preview' in state, false);
  for (const token of [STAFF_TOK, ADMIN_TOK]) {
    setCookie(token);
    const shiftRes = await shiftsRoute.GET(new Request('http://localhost/api/admin/shifts?branch=down-town'));
    assert.equal(shiftRes.status, 200);
    const shiftBody = await shiftRes.json() as Record<string, unknown>;
    assert.equal('preview' in shiftBody, false);
    const open = shiftBody.openShift as Record<string, unknown> | null;
    assert.ok(open);
    for (const key of ['expectedCashMinor', 'cashMinor', 'cardMinor', 'orderCount']) {
      assert.equal(key in shiftBody, false);
      assert.equal(key in open, false);
    }
  }

  // Close shift with exact counted cash and verify frozen summary figures
  const closed = await closeShift(dtScope, shift.id, { countedCashMinor: 50000 + unit, note: 'All good' }, ctx, new Date('2026-10-23T12:20:00Z'));
  assert.equal(closed.status, 'closed');
  assert.equal(closed.summary?.orderCount, 2);
  assert.equal(closed.summary?.cashMinor, unit);
  assert.equal(closed.summary?.cardMinor, unit);
  assert.equal(closed.summary?.expectedCashMinor, 50000 + unit);
  assert.equal(closed.summary?.overShortMinor, 0);

  // Voiding an order AFTER close must NOT rewrite the frozen closed shift report
  await voidOrder({ kind: 'all' }, oCash.id, { reason: 'staff_error' }, ctx, 'admin');
  const stored = await getClosedShift('admin', shift.id);
  assert.equal(stored.summary?.orderCount, 2);
  assert.equal(stored.summary?.cashMinor, unit);

  // Next state same business day shows todayClosed (no financial figures) and prefills float
  const sameDayState = await getShiftState(dtScope, 'down-town', new Date('2026-10-23T13:00:00Z'));
  assert.equal(sameDayState.openShift, null);
  assert.equal(sameDayState.businessDate, '2026-10-23');
  assert.equal(sameDayState.todayClosed?.id, shift.id);
  assert.equal('cashMinor' in (sameDayState.todayClosed ?? {}), false);
  assert.equal(sameDayState.previousClosingCashMinor, 50000 + unit);

  // Cannot open a second shift on the same business day after closing
  await assert.rejects(
    () => openShift(dtScope, { branchId: 'down-town', openingFloatMinor: 50000 + unit }, ctx, new Date('2026-10-23T13:05:00Z')),
    /SHIFT_ALREADY_CLOSED_TODAY/,
  );

  // Opening on the next business day (06:00 AM Qatar = 03:00Z) succeeds and closes cleanly later
  const nextDayShift = await openShift(
    dtScope,
    { branchId: 'down-town', openingFloatMinor: 50000 + unit },
    ctx,
    new Date('2026-10-24T03:00:00Z'),
  );
  assert.equal(nextDayShift.businessDate, '2026-10-24');
  await closeShift(dtScope, nextDayShift.id, { countedCashMinor: 50000 + unit }, ctx, new Date('2026-10-24T19:00:00Z'));

  // Closing a missed shift left open from yesterday does NOT block opening today
  const alThumama = { kind: 'branch' as const, branchId: 'al-thumama' as const };
  const missedYesterday = await openShift(alThumama, { branchId: 'al-thumama', openingFloatMinor: 10000 }, ctx, new Date('2026-10-20T12:00:00Z'));
  await closeShift(alThumama, missedYesterday.id, { countedCashMinor: 10000 }, ctx, new Date('2026-10-21T03:05:00Z'));
  const openedToday = await openShift(alThumama, { branchId: 'al-thumama', openingFloatMinor: 10000 }, ctx, new Date('2026-10-21T03:10:00Z'));
  assert.equal(openedToday.businessDate, '2026-10-21');
});

test('staff cannot access closed shift history, closed shift report, or dashboard money figures', async () => {
  await assert.rejects(() => listClosedShifts('branch_staff', 'down-town'), /FORBIDDEN/);
  await assert.rejects(() => getClosedShift('branch_staff', 'SH-00000000-0000-0000-0000-000000000000'), /FORBIDDEN/);

  // /api/admin/operations returns live counts only for staff — zero money figures leave server
  setCookie(STAFF_TOK);
  const staffRes = await opsRoute.GET(new Request('http://localhost/api/admin/operations?period=today'));
  assert.equal(staffRes.status, 200);
  const staffBody = await staffRes.json() as Record<string, unknown>;
  assert.ok(staffBody.counts);
  assert.equal('metrics' in staffBody, false);
  assert.equal('series' in staffBody, false);
  assert.equal('branches' in staffBody, false);

  // Admin still gets full dashboard metrics
  setCookie(ADMIN_TOK);
  const adminRes = await opsRoute.GET(new Request('http://localhost/api/admin/operations?period=today'));
  assert.equal(adminRes.status, 200);
  const adminBody = await adminRes.json() as Record<string, unknown>;
  assert.ok(adminBody.metrics);
  assert.ok(Array.isArray(adminBody.series));
});
