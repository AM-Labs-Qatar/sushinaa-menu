import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareTestDb } from "./helpers/test-db";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { testPassword } from "./helpers/credentials";

const nodeRequire = createRequire(import.meta.url);
const ENV_PASSWORD = testPassword();

let auth: typeof import("../src/cms/auth");
let passwords: typeof import("../src/cms/passwords");
let db: (typeof import("../src/cms/db"))["db"];
let dir: string;
const ctx = { actor: "test-staff", ip: null, userAgent: null };
const cookieJar: unknown[][] = [];

function installCookies() {
  const headers = nodeRequire("next/headers") as { cookies: unknown };
  headers.cookies = async () => ({
    get: () => undefined,
    set: (...args: unknown[]) => {
      cookieJar.push(args);
    },
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sn-env-admin-"));
  process.env.CMS_DATABASE_URL = `file:${join(dir, "test.db")}`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "preview";
  process.env.CMS_ADMIN_PASSWORD = ENV_PASSWORD;
  delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  installCookies();
  auth = await import("../src/cms/auth");
  passwords = await import("../src/cms/passwords");
  const cmsDb = await import("../src/cms/db");
  db = cmsDb.db;
  await cmsDb.initDb();
});
after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.CMS_ADMIN_USERNAME;
  delete process.env.CMS_ADMIN_PASSWORD;
});

const uniq = () => randomUUID().slice(0, 8);
async function adminRow(id: string) {
  return (
    await db.execute({
      sql: "SELECT disabled_at,password_hash,auth_version,updated_at FROM staff_users WHERE id=?",
      args: [id],
    })
  ).rows[0];
}
async function sessionCount(id: string) {
  return Number(
    (
      await db.execute({
        sql: "SELECT COUNT(*) AS n FROM staff_sessions WHERE user_id=?",
        args: [id],
      })
    ).rows[0].n,
  );
}
async function seedEnvAdmin(username: string, disabled: boolean) {
  const staleHash = await passwords.hashPassword(testPassword());
  const id = `US-${randomUUID()}`;
  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
      VALUES (?,?,?,'admin',NULL,1,?,?,?)`,
    args: [id, username, staleHash, disabled ? now : null, now, now],
  });
  return { id, staleHash, now };
}

describe("env admin disable", { concurrency: false }, () => {
  test("a disabled env admin stays disabled on sign-in", async () => {
    const username = `env-off-${uniq()}`;
    process.env.CMS_ADMIN_USERNAME = username;
    const { id, staleHash, now } = await seedEnvAdmin(username, true);
    const cookiesBefore = cookieJar.length;
    await assert.rejects(auth.login(ctx, [], username), /Sign-in failed/);
    const row = await adminRow(id);
    assert.equal(row.disabled_at, now);
    assert.equal(row.password_hash, staleHash);
    assert.equal(Number(row.auth_version), 1);
    assert.equal(row.updated_at, now);
    assert.equal(await sessionCount(id), 0);
    assert.equal(cookieJar.length, cookiesBefore);
  });

  test("an enabled env admin still gets its password kept in sync", async () => {
    const username = `env-on-${uniq()}`;
    process.env.CMS_ADMIN_USERNAME = username;
    const { id, staleHash } = await seedEnvAdmin(username, false);
    const cookiesBefore = cookieJar.length;
    await auth.login(ctx, [], username);
    const row = await adminRow(id);
    assert.equal(row.disabled_at, null);
    assert.notEqual(row.password_hash, staleHash);
    assert.equal(
      await passwords.verifyPassword(ENV_PASSWORD, String(row.password_hash)),
      true,
    );
    assert.equal(await sessionCount(id), 1);
    assert.equal(cookieJar.length, cookiesBefore + 1);
    assert.equal(cookieJar[cookieJar.length - 1][0], "sushinaa-admin");
  });
});
