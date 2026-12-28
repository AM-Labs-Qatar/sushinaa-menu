import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareTestDb } from './helpers/test-db';
import { randomUUID } from 'node:crypto';
import { testPassword } from './helpers/credentials';

const PASSWORD = testPassword();

let staff: typeof import('../src/cms/staff');
let auth: typeof import('../src/cms/auth');
let db: (typeof import('../src/cms/db'))['db'];
let dir: string;
const ctx = { actor: 'test-staff', ip: null, userAgent: null };
const admin = { kind: 'all' as const };
const adminActor = { userId: 'US-admin', username: 'env-admin', role: 'admin' as const, branchScope: admin, allowedBranches: [] as const };

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sn-staff-disable-'));
  process.env.CMS_DATABASE_URL = `file:${join(dir, 'test.db')}`;
  process.env.CMS_DATABASE_AUTH_TOKEN = '';
  process.env.VERCEL = '';
  process.env.VERCEL_ENV = 'preview';
  delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  staff = await import('../src/cms/staff');
  auth = await import('../src/cms/auth');
  const cmsDb = await import('../src/cms/db');
  db = cmsDb.db;
  await cmsDb.initDb();
});
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const rejected = async (promise: Promise<unknown>, code: string) => assert.rejects(promise, (error: unknown) => error instanceof Error && error.message === code);
const uniq = () => randomUUID().slice(0, 8);
async function staffRow(id: string) { return (await db.execute({ sql: 'SELECT id,username,role,disabled_at,auth_version FROM staff_users WHERE id=?', args: [id] })).rows[0]; }
async function deniedCount(actorId: string) { return (await db.execute({ sql: "SELECT COUNT(*) AS n FROM audit WHERE action='user.change_denied' AND entity_id=?", args: [actorId] })).rows[0].n; }
async function makeAdmin(username: string) { return staff.createStaff(adminActor, { username, password: PASSWORD, role: 'admin', branchId: null }, ctx); }
async function makeStaff(username: string) { return staff.createStaff(adminActor, { username, password: PASSWORD, role: 'branch_staff', branchId: 'down-town' }, ctx); }

describe('staff disable guards', { concurrency: false }, () => {
  test('an admin cannot disable their own account', async () => {
    const username = `self-${uniq()}`;
    const created = await makeAdmin(username);
    const actor = { userId: created.id, username, role: 'admin' as const, branchScope: admin, allowedBranches: [] as const };
    await rejected(staff.changeStaff(actor, created.id, { disabled: true }, { ...ctx, actor: username }), 'CANNOT_DISABLE_SELF');
    assert.equal((await staffRow(created.id)).disabled_at, null);
    assert.equal(Number(await deniedCount(created.id)), 1);
  });

  test('the last active admin cannot be disabled', async () => {
    const last = await makeAdmin(`last-${uniq()}`);
    // Clear every other active admin first, whatever earlier tests left
    // behind, so this admin really is the last one standing.
    const actives = (await db.execute({ sql: "SELECT id FROM staff_users WHERE role='admin' AND disabled_at IS NULL" })).rows;
    for (const row of actives) {
      if (String(row.id) !== last.id) await staff.changeStaff(adminActor, String(row.id), { disabled: true }, ctx);
    }
    const before = Number(await deniedCount(adminActor.userId));
    await rejected(staff.changeStaff(adminActor, last.id, { disabled: true }, { ...ctx, actor: adminActor.username }), 'LAST_ACTIVE_ADMIN');
    assert.equal((await staffRow(last.id)).disabled_at, null);
    assert.equal(Number(await deniedCount(adminActor.userId)), before + 1);
  });

  test('disabling a non-last admin works', async () => {
    const keeper = await makeAdmin(`keeper-${uniq()}`);
    const target = await makeAdmin(`target-${uniq()}`);
    const token = randomUUID();
    await db.execute({
      sql: 'INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,?,?,?)',
      args: [auth.tokenHash(token), target.id, 1, Date.now() + 60_000, new Date().toISOString()],
    });
    assert.ok(await auth.staffFromToken(token));
    await staff.changeStaff(adminActor, target.id, { disabled: true }, ctx);
    const after = await staffRow(target.id);
    assert.notEqual(after.disabled_at, null);
    assert.equal(Number(after.auth_version), 2);
    assert.equal(await auth.staffFromToken(token), null);
    const changed = (await db.execute({ sql: "SELECT diff FROM audit WHERE action='user.changed' AND entity_id=? ORDER BY id", args: [target.id] })).rows;
    assert.deepEqual(JSON.parse(String(changed[changed.length - 1].diff)).disabled, { from: false, to: true });
    assert.equal((await staffRow(keeper.id)).disabled_at, null);
  });

  test('disabling a non-admin works', async () => {
    const created = await makeStaff(`member-${uniq()}`);
    await staff.changeStaff(adminActor, created.id, { disabled: true }, ctx);
    assert.notEqual((await staffRow(created.id)).disabled_at, null);
  });

  test('the last active admin cannot be demoted to branch staff', async () => {
    const last = await makeAdmin(`demote-${uniq()}`);
    const actives = (await db.execute({ sql: "SELECT id FROM staff_users WHERE role='admin' AND disabled_at IS NULL" })).rows;
    for (const row of actives) {
      if (String(row.id) !== last.id) await staff.changeStaff(adminActor, String(row.id), { disabled: true }, ctx);
    }
    await rejected(
      staff.changeStaff(adminActor, last.id, { role: 'branch_staff', branchIds: ['down-town'] }, { ...ctx, actor: adminActor.username }),
      'LAST_ACTIVE_ADMIN',
    );
    const row = await staffRow(last.id);
    assert.equal(String(row.role), 'admin');
    assert.equal(row.disabled_at, null);
  });

  test('concurrent disables cannot remove the last active admin', async () => {
    const first = await makeAdmin(`race-a-${uniq()}`);
    const second = await makeAdmin(`race-b-${uniq()}`);
    const actives = (await db.execute({ sql: "SELECT id FROM staff_users WHERE role='admin' AND disabled_at IS NULL" })).rows;
    for (const row of actives) {
      const id = String(row.id);
      if (id !== first.id && id !== second.id) await staff.changeStaff(adminActor, id, { disabled: true }, ctx);
    }
    const results = await Promise.allSettled([
      staff.changeStaff(adminActor, first.id, { disabled: true }, ctx),
      staff.changeStaff(adminActor, second.id, { disabled: true }, ctx),
    ]);
    const remaining = Number((await db.execute({
      sql: "SELECT COUNT(*) AS n FROM staff_users WHERE role='admin' AND disabled_at IS NULL",
    })).rows[0].n);
    assert.equal(remaining, 1);
    const rejectedLast = results.filter((result) => result.status === 'rejected');
    assert.equal(rejectedLast.length, 1);
    assert.equal(rejectedLast[0].status === 'rejected' && rejectedLast[0].reason instanceof Error ? rejectedLast[0].reason.message : '', 'LAST_ACTIVE_ADMIN');
  });
});
