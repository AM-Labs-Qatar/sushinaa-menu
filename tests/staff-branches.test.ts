import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { prepareTestDb } from './helpers/test-db';

const nodeRequire = createRequire(import.meta.url);

let staff: typeof import('../src/cms/staff');
let auth: typeof import('../src/cms/auth');
let db: (typeof import('../src/cms/db'))['db'];
let dir: string;
const ctx = { actor: 'test-staff', ip: null, userAgent: null };
const admin = { kind: 'all' as const };
const adminActor = { userId: 'US-admin', username: 'env-admin', role: 'admin' as const, branchScope: admin, allowedBranches: [] as const };

let cookieValue: string | undefined;
function installCookies() {
  const headers = nodeRequire('next/headers') as { cookies: unknown };
  headers.cookies = async () => ({
    get: () => (cookieValue ? { value: cookieValue } : undefined),
    set: (name: string, value: string) => {
      if (name === 'sushinaa-admin') cookieValue = value;
    },
    delete: () => { cookieValue = undefined; },
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sn-staff-branches-'));
  process.env.CMS_DATABASE_URL = `file:${join(dir, 'test.db')}`;
  process.env.CMS_DATABASE_AUTH_TOKEN = '';
  process.env.VERCEL = '';
  process.env.VERCEL_ENV = 'preview';
  delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  installCookies();
  staff = await import('../src/cms/staff');
  auth = await import('../src/cms/auth');
  const cmsDb = await import('../src/cms/db');
  db = cmsDb.db;
  await cmsDb.initDb();
});
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const uniq = () => randomUUID().slice(0, 8);

describe('staff multi-branch access', { concurrency: false }, () => {
  test('createStaff stores multiple branchIds and listStaff returns them', async () => {
    const username = `multi-${uniq()}`;
    const created = await staff.createStaff(adminActor, {
      username,
      password: 'password12',
      role: 'branch_staff',
      branchIds: ['down-town', 'west-bay'],
    }, ctx);
    const listed = await staff.listStaff();
    const row = listed.find((item) => item.id === created.id);
    assert.ok(row);
    assert.deepEqual(row.branchIds.slice().sort(), ['down-town', 'west-bay']);
    assert.equal(row.branchId, 'down-town');
    const join = (await db.execute({
      sql: 'SELECT branch_id FROM staff_user_branches WHERE user_id=? ORDER BY branch_id',
      args: [created.id],
    })).rows.map((item) => String(item.branch_id));
    assert.deepEqual(join, ['down-town', 'west-bay']);
  });

  test('legacy branch_id rows are backfilled into staff_user_branches', async () => {
    const id = `US-${randomUUID()}`;
    const now = new Date().toISOString();
    await db.execute({
      sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
        VALUES (?,?,?,'branch_staff',?,1,NULL,?,?)`,
      args: [id, `legacy-${uniq()}`, 'x', 'al-thumama', now, now],
    });
    await db.execute(`
      INSERT OR IGNORE INTO staff_user_branches (user_id, branch_id)
      SELECT id, branch_id FROM staff_users WHERE branch_id IS NOT NULL
    `);
    const assigned = await staff.assignedBranches(id);
    assert.deepEqual(assigned, ['al-thumama']);
  });

  test('one-branch login auto-sets active branch', async () => {
    const username = `one-${uniq()}`;
    await staff.createStaff(adminActor, {
      username, password: 'password12', role: 'branch_staff', branchIds: ['west-bay'],
    }, ctx);
    cookieValue = undefined;
    const result = await auth.login(ctx, [], username);
    assert.equal(result.needsBranch, false);
    assert.deepEqual(result.branches, ['west-bay']);
    assert.ok(cookieValue);
    const principal = await auth.staffFromToken(cookieValue);
    assert.deepEqual(principal?.branchScope, { kind: 'branch', branchId: 'west-bay' });
  });

  test('multi-branch login requires select and locks afterwards', async () => {
    const username = `pick-${uniq()}`;
    await staff.createStaff(adminActor, {
      username, password: 'password12', role: 'branch_staff', branchIds: ['down-town', 'al-khor'],
    }, ctx);
    cookieValue = undefined;
    const result = await auth.login(ctx, [], username);
    assert.equal(result.needsBranch, true);
    assert.deepEqual(result.branches.slice().sort(), ['al-khor', 'down-town']);
    const before = await auth.staffFromToken(cookieValue);
    assert.equal(before?.branchScope.kind, 'none');
    assert.ok(auth.needsBranchSelection(before!));

    await assert.rejects(auth.setSessionBranch('west-bay'), (error: unknown) =>
      error instanceof Error && error.message === 'INVALID');

    await auth.setSessionBranch('al-khor');
    const locked = await auth.staffFromToken(cookieValue);
    assert.deepEqual(locked?.branchScope, { kind: 'branch', branchId: 'al-khor' });

    await assert.rejects(auth.setSessionBranch('down-town'), (error: unknown) =>
      error instanceof Error && error.message === 'CONFLICT');
    const still = await auth.staffFromToken(cookieValue);
    assert.deepEqual(still?.branchScope, { kind: 'branch', branchId: 'al-khor' });
  });

  test('branch assignment change invalidates sessions', async () => {
    const username = `move-${uniq()}`;
    const created = await staff.createStaff(adminActor, {
      username, password: 'password12', role: 'branch_staff', branchIds: ['down-town'],
    }, ctx);
    cookieValue = undefined;
    await auth.login(ctx, [], username);
    assert.ok(await auth.staffFromToken(cookieValue));
    await staff.changeStaff(adminActor, created.id, { branchIds: ['west-bay', 'al-thumama'] }, ctx);
    assert.equal(await auth.staffFromToken(cookieValue), null);
    const listed = (await staff.listStaff()).find((row) => row.id === created.id);
    assert.deepEqual(listed?.branchIds.slice().sort(), ['al-thumama', 'west-bay']);
  });
});
