import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { menuSchema } from "../src/cms/schema";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import { withOrderingMode } from "../src/branches/ordering-modes";
import { prepareTestDb } from "./helpers/test-db";
import { testPassword } from "./helpers/credentials";

const PASSWORD = testPassword();

const nodeRequire = createRequire(import.meta.url);

let staff: typeof import("../src/cms/staff");
let auth: typeof import("../src/cms/auth");
let ordersRoute: typeof import("../src/app/api/admin/orders/route");
let shiftsRoute: typeof import("../src/app/api/admin/shifts/route");
let couponPreviewRoute: typeof import("../src/app/api/admin/orders/coupon-preview/route");
let sessionBranchRoute: typeof import("../src/app/api/admin/session/branch/route");
let staffIdRoute: typeof import("../src/app/api/admin/staff/[id]/route");
let staffCreatePolicy: typeof import("../src/ordering/staff-create/policy");
let shifts: typeof import("../src/ordering/shifts");
let db: (typeof import("../src/cms/db"))["db"];
let dir: string;
const ctx = { actor: "test-staff", ip: null, userAgent: null };
const admin = { kind: "all" as const };
const adminActor = {
  userId: "US-admin",
  username: "env-admin",
  role: "admin" as const,
  branchScope: admin,
  allowedBranches: [] as const,
};

const baseMenu = menuSchema.parse(
  JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
);
const staffMenu = {
  ...baseMenu,
  branches: baseMenu.branches.map((branch) => ({
    ...branch,
    orderingModes: withOrderingMode(
      branch.orderingModes ?? ["pickup"],
      "staff",
      true,
    ),
    hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
  })),
};
const sampleDish = staffMenu.dishes.find(
  (d) =>
    d.channels.pickup.visible &&
    d.channels.pickup.available &&
    d.kind.type === "simple",
)!;
const sampleSelection = defaultSelection(sampleDish);
const sampleUnit = Math.round(unitPrice(sampleDish, sampleSelection) * 100);

let cookieValue: string | undefined;
function installCookies() {
  const headers = nodeRequire("next/headers") as { cookies: unknown };
  headers.cookies = async () => ({
    get: () => (cookieValue ? { value: cookieValue } : undefined),
    set: (name: string, value: string) => {
      if (name === "sushinaa-admin") cookieValue = value;
    },
    delete: () => {
      cookieValue = undefined;
    },
  });
}

function jsonReq(
  url: string,
  method: "GET" | "POST",
  body?: unknown,
  contentType = "application/json",
) {
  const headers: Record<string, string> = {
    origin: "http://localhost",
    host: "localhost",
  };
  if (method === "POST" && contentType) headers["content-type"] = contentType;
  return new Request(url, {
    method,
    headers,
    ...(body !== undefined
      ? { body: typeof body === "string" ? body : JSON.stringify(body) }
      : {}),
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sn-staff-branches-"));
  process.env.CMS_DATABASE_URL = `file:${join(dir, "test.db")}`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "preview";
  delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  installCookies();
  const repo = await import("../src/ordering/checkout/repository");
  await repo.initOrders();
  staff = await import("../src/cms/staff");
  auth = await import("../src/cms/auth");
  ordersRoute = await import("../src/app/api/admin/orders/route");
  shiftsRoute = await import("../src/app/api/admin/shifts/route");
  couponPreviewRoute =
    await import("../src/app/api/admin/orders/coupon-preview/route");
  sessionBranchRoute =
    await import("../src/app/api/admin/session/branch/route");
  staffIdRoute = await import("../src/app/api/admin/staff/[id]/route");
  staffCreatePolicy = await import("../src/ordering/staff-create/policy");
  shifts = await import("../src/ordering/shifts");
  const cmsDb = await import("../src/cms/db");
  db = cmsDb.db;
  await cmsDb.initDb();
  await db.execute({
    sql: "INSERT OR REPLACE INTO menu (id, revision, content) VALUES (1, 1, ?)",
    args: [JSON.stringify(staffMenu)],
  });
});
after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const uniq = () => randomUUID().slice(0, 8);

describe("staff multi-branch access", { concurrency: false }, () => {
  test("createStaff stores multiple branchIds and listStaff returns them", async () => {
    const username = `multi-${uniq()}`;
    const created = await staff.createStaff(
      adminActor,
      {
        username,
        password: PASSWORD,
        role: "branch_staff",
        branchIds: ["down-town", "west-bay"],
      },
      ctx,
    );
    const listed = await staff.listStaff();
    const row = listed.find((item) => item.id === created.id);
    assert.ok(row);
    assert.deepEqual(row.branchIds.slice().sort(), ["down-town", "west-bay"]);
    assert.equal(row.branchId, "down-town");
    const join = (
      await db.execute({
        sql: "SELECT branch_id FROM staff_user_branches WHERE user_id=? ORDER BY branch_id",
        args: [created.id],
      })
    ).rows.map((item) => String(item.branch_id));
    assert.deepEqual(join, ["down-town", "west-bay"]);
  });

  test("legacy branch_id rows are backfilled into staff_user_branches", async () => {
    const id = `US-${randomUUID()}`;
    const now = new Date().toISOString();
    await db.execute({
      sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
        VALUES (?,?,?,'branch_staff',?,1,NULL,?,?)`,
      args: [id, `legacy-${uniq()}`, "x", "al-thumama", now, now],
    });
    await db.execute(`
      INSERT OR IGNORE INTO staff_user_branches (user_id, branch_id)
      SELECT id, branch_id FROM staff_users WHERE branch_id IS NOT NULL
    `);
    const assigned = await staff.assignedBranches(id);
    assert.deepEqual(assigned, ["al-thumama"]);
  });

  test("one-branch login auto-sets active branch", async () => {
    const username = `one-${uniq()}`;
    await staff.createStaff(
      adminActor,
      {
        username,
        password: PASSWORD,
        role: "branch_staff",
        branchIds: ["west-bay"],
      },
      ctx,
    );
    cookieValue = undefined;
    const result = await auth.login(ctx, [], username);
    assert.equal(result.needsBranch, false);
    assert.deepEqual(result.branches, ["west-bay"]);
    assert.ok(cookieValue);
    const principal = await auth.staffFromToken(cookieValue);
    assert.deepEqual(principal?.branchScope, {
      kind: "branch",
      branchId: "west-bay",
    });
  });

  test("multi-branch login requires select and locks afterwards", async () => {
    const username = `pick-${uniq()}`;
    await staff.createStaff(
      adminActor,
      {
        username,
        password: PASSWORD,
        role: "branch_staff",
        branchIds: ["down-town", "al-khor"],
      },
      ctx,
    );
    cookieValue = undefined;
    const result = await auth.login(ctx, [], username);
    assert.equal(result.needsBranch, true);
    assert.deepEqual(result.branches.slice().sort(), ["al-khor", "down-town"]);
    const before = await auth.staffFromToken(cookieValue);
    assert.equal(before?.branchScope.kind, "none");
    assert.ok(auth.needsBranchSelection(before!));

    await assert.rejects(
      auth.setSessionBranch("west-bay"),
      (error: unknown) => error instanceof Error && error.message === "INVALID",
    );

    await auth.setSessionBranch("al-khor");
    const locked = await auth.staffFromToken(cookieValue);
    assert.deepEqual(locked?.branchScope, {
      kind: "branch",
      branchId: "al-khor",
    });

    await assert.rejects(
      auth.setSessionBranch("down-town"),
      (error: unknown) =>
        error instanceof Error && error.message === "CONFLICT",
    );
    const still = await auth.staffFromToken(cookieValue);
    assert.deepEqual(still?.branchScope, {
      kind: "branch",
      branchId: "al-khor",
    });
  });

  test("branch assignment change invalidates sessions", async () => {
    const username = `move-${uniq()}`;
    const created = await staff.createStaff(
      adminActor,
      {
        username,
        password: PASSWORD,
        role: "branch_staff",
        branchIds: ["down-town"],
      },
      ctx,
    );
    cookieValue = undefined;
    await auth.login(ctx, [], username);
    assert.ok(await auth.staffFromToken(cookieValue));
    await staff.changeStaff(
      adminActor,
      created.id,
      { branchIds: ["west-bay", "al-thumama"] },
      ctx,
    );
    assert.equal(await auth.staffFromToken(cookieValue), null);
    const listed = (await staff.listStaff()).find(
      (row) => row.id === created.id,
    );
    assert.deepEqual(listed?.branchIds.slice().sort(), [
      "al-thumama",
      "west-bay",
    ]);
  });

  test("unselected multi-branch session cannot call order, shift, or coupon-preview APIs", async () => {
    const username = `unselected-${uniq()}`;
    await staff.createStaff(
      adminActor,
      {
        username,
        password: PASSWORD,
        role: "branch_staff",
        branchIds: ["down-town", "al-thumama"],
      },
      ctx,
    );
    cookieValue = undefined;
    const loginRes = await auth.login(ctx, [], username);
    assert.equal(loginRes.needsBranch, true);

    const beforeOrders = Number(
      (await db.execute("SELECT COUNT(*) AS n FROM orders")).rows[0].n,
    );
    const beforeShifts = Number(
      (await db.execute("SELECT COUNT(*) AS n FROM cashier_shifts")).rows[0].n,
    );

    for (const targetBranch of ["down-town", "west-bay"] as const) {
      const orderRes = await ordersRoute.POST(
        jsonReq("http://localhost/api/admin/orders", "POST", {
          branchId: targetBranch,
          plate: "Q12345",
          phone: "",
          instructions: "",
          couponCode: "",
          idempotencyKey: randomUUID().replace(/-/g, "").slice(0, 32),
          lines: [
            {
              dishId: sampleDish.id,
              selection: sampleSelection,
              quantity: 1,
              note: "",
              expectedUnitMinor: sampleUnit,
            },
          ],
        }),
      );
      assert.equal(orderRes.status, 403);

      const shiftGet = await shiftsRoute.GET(
        jsonReq(
          `http://localhost/api/admin/shifts?branch=${targetBranch}`,
          "GET",
        ),
      );
      assert.equal(shiftGet.status, 403);

      const shiftPost = await shiftsRoute.POST(
        jsonReq("http://localhost/api/admin/shifts", "POST", {
          branchId: targetBranch,
          openingFloatMinor: 10000,
        }),
      );
      assert.equal(shiftPost.status, 403);
    }

    const previewRes = await couponPreviewRoute.POST(
      jsonReq("http://localhost/api/admin/orders/coupon-preview", "POST", {
        code: "TEST10",
        subtotalMinor: 5000,
      }),
    );
    assert.equal(previewRes.status, 403);

    const afterOrders = Number(
      (await db.execute("SELECT COUNT(*) AS n FROM orders")).rows[0].n,
    );
    const afterShifts = Number(
      (await db.execute("SELECT COUNT(*) AS n FROM cashier_shifts")).rows[0].n,
    );
    assert.equal(afterOrders, beforeOrders);
    assert.equal(afterShifts, beforeShifts);
  });

  test("scope kind none fails closed in staff-create policy and shift branch resolution", async () => {
    assert.throws(
      () =>
        staffCreatePolicy.assertStaffCreateAllowed(staffMenu, "down-town", {
          kind: "none",
        }),
      (error: unknown) =>
        error instanceof Error && error.message === "FORBIDDEN",
    );
    await assert.rejects(
      shifts.getShiftState({ kind: "none" }, "down-town"),
      (error: unknown) =>
        error instanceof Error && error.message === "FORBIDDEN",
    );
    await assert.rejects(
      shifts.openShift(
        { kind: "none" },
        { branchId: "down-town", openingFloatMinor: 1000 },
        ctx,
      ),
      (error: unknown) =>
        error instanceof Error && error.message === "FORBIDDEN",
    );
  });

  test("branch_staff with zero assigned branches cannot log in or resolve session", async () => {
    const id = `US-${randomUUID()}`;
    const username = `nobranch-${uniq()}`;
    const now = new Date().toISOString();
    await db.execute({
      sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
        VALUES (?,?,?,'branch_staff',NULL,1,NULL,?,?)`,
      args: [id, username, "x", now, now],
    });
    cookieValue = undefined;
    await assert.rejects(auth.login(ctx, [], username), /Sign-in failed/);

    const orphanToken = `orphan-${uniq()}`;
    await db.execute({
      sql: `INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at,active_branch_id)
        VALUES (?,?,?,?,?,NULL)`,
      args: [auth.tokenHash(orphanToken), id, 1, Date.now() + 3600_000, now],
    });
    assert.equal(await auth.staffFromToken(orphanToken), null);
  });

  test("session/branch route enforces JSON, locks branch once, audits selection, and returns 409 on change", async () => {
    const username = `route-${uniq()}`;
    await staff.createStaff(
      adminActor,
      {
        username,
        password: PASSWORD,
        role: "branch_staff",
        branchIds: ["down-town", "al-thumama"],
      },
      ctx,
    );
    cookieValue = undefined;
    await auth.login(ctx, [], username);

    const badCt = await sessionBranchRoute.POST(
      jsonReq(
        "http://localhost/api/admin/session/branch",
        "POST",
        { branchId: "down-town" },
        "text/plain",
      ),
    );
    assert.equal(badCt.status, 415);

    const okRes = await sessionBranchRoute.POST(
      jsonReq("http://localhost/api/admin/session/branch", "POST", {
        branchId: "al-thumama",
      }),
    );
    assert.equal(okRes.status, 200);

    const auditRows = (
      await db.execute({
        sql: "SELECT actor, label, diff FROM audit WHERE action='session.branch_selected' AND actor=?",
        args: [username],
      })
    ).rows;
    assert.equal(auditRows.length, 1);
    assert.equal(String(auditRows[0].label), "al-thumama");

    const conflictRes = await sessionBranchRoute.POST(
      jsonReq("http://localhost/api/admin/session/branch", "POST", {
        branchId: "down-town",
      }),
    );
    assert.equal(conflictRes.status, 409);
  });

  test("canonical branch order avoids spurious audit diff on reordered branchIds", async () => {
    const username = `order-${uniq()}`;
    const created = await staff.createStaff(
      adminActor,
      {
        username,
        password: PASSWORD,
        role: "branch_staff",
        branchIds: ["west-bay", "down-town"],
      },
      ctx,
    );
    const row = (await staff.listStaff()).find(
      (item) => item.id === created.id,
    );
    assert.deepEqual(row?.branchIds, ["down-town", "west-bay"]);

    await staff.changeStaff(
      adminActor,
      created.id,
      { branchIds: ["west-bay", "down-town"] },
      ctx,
    );
    const changes = (
      await db.execute({
        sql: "SELECT diff FROM audit WHERE action='user.changed' AND entity_id=? ORDER BY id DESC LIMIT 1",
        args: [created.id],
      })
    ).rows;
    const diff = JSON.parse(String(changes[0].diff)) as Record<string, unknown>;
    assert.equal(diff.branches, undefined);
    assert.equal(diff.branch, undefined);
  });

  test("POST /api/admin/staff/[id] rejects admin role with branches", async () => {
    const username = `admguard-${uniq()}`;
    const created = await staff.createStaff(
      adminActor,
      {
        username,
        password: PASSWORD,
        role: "branch_staff",
        branchIds: ["down-town"],
      },
      ctx,
    );
    cookieValue = undefined;
    const prevUser = process.env.CMS_ADMIN_USERNAME;
    const prevPass = process.env.CMS_ADMIN_PASSWORD;
    process.env.CMS_ADMIN_USERNAME = `env-${uniq()}`;
    process.env.CMS_ADMIN_PASSWORD = randomUUID();
    try {
      await auth.login(ctx, [], process.env.CMS_ADMIN_USERNAME);

      const res = await staffIdRoute.POST(
        jsonReq(`http://localhost/api/admin/staff/${created.id}`, "POST", {
          role: "admin",
          branchIds: ["down-town"],
        }),
        { params: Promise.resolve({ id: created.id }) },
      );
      assert.equal(res.status, 400);
    } finally {
      if (prevUser === undefined) delete process.env.CMS_ADMIN_USERNAME;
      else process.env.CMS_ADMIN_USERNAME = prevUser;
      if (prevPass === undefined) delete process.env.CMS_ADMIN_PASSWORD;
      else process.env.CMS_ADMIN_PASSWORD = prevPass;
    }
  });
});
