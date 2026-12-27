import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { menuSchema } from "../src/cms/schema";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import { withOrderingMode } from "../src/branches/ordering-modes";
import { prepareTestDb } from "./helpers/test-db";

const nodeRequire = createRequire(import.meta.url);
const ADMIN_TOKEN = "supervisor-admin-token";
const STAFF_TOKEN = "supervisor-staff-token";
const OTHER_STAFF_TOKEN = "supervisor-other-staff-token";

let db: (typeof import("../src/cms/db"))["db"];
let manageRoute: typeof import("../src/app/api/admin/supervisor-pin/route");
let verifyRoute: typeof import("../src/app/api/admin/supervisor-pin/verify/route");
let approval: typeof import("../src/ordering/supervisor-approval");
let dir: string;

const baseMenu = menuSchema.parse(
  JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
);
const menu = {
  ...baseMenu,
  branches: baseMenu.branches.map((branch) =>
    branch.slug === "down-town"
      ? {
          ...branch,
          orderingModes: withOrderingMode(
            branch.orderingModes ?? ["pickup"],
            "staff",
            true,
          ),
        }
      : branch,
  ),
};
const dish = menu.dishes.find(
  (d) =>
    d.channels.pickup.visible &&
    d.channels.pickup.available &&
    d.kind.type === "simple" &&
    unitPrice(d, defaultSelection(d)) > 0,
);
if (!dish) throw new Error("fixture menu has no priced simple dish");

function installStaffCookie(token: string) {
  const headers = nodeRequire("next/headers") as { cookies: unknown };
  headers.cookies = async () => ({
    get: (name: string) =>
      name === "sushinaa-admin" ? { value: token } : undefined,
  });
}

function post(url: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: {
      origin: "http://localhost",
      host: "localhost",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sn-supervisor-"));
  process.env.CMS_DATABASE_URL = `file:${join(dir, "test.db")}`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "preview";
  delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  installStaffCookie(ADMIN_TOKEN);
  const repository = await import("../src/ordering/checkout/repository");
  await repository.initOrders();
  ({ db } = await import("../src/cms/db"));
  const stored = {
    ...menu,
    branches: menu.branches.map((branch) => ({
      ...branch,
      hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
    })),
  };
  await db.execute({
    sql: "INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)",
    args: [JSON.stringify(stored)],
  });
  const now = new Date().toISOString();
  for (const [userId, username, token, role, branchId] of [
    ["US-supervisor-admin", "supervisor-admin", ADMIN_TOKEN, "admin", null],
    [
      "US-supervisor-staff",
      "supervisor-staff",
      STAFF_TOKEN,
      "branch_staff",
      "down-town",
    ],
    [
      "US-supervisor-other",
      "supervisor-other",
      OTHER_STAFF_TOKEN,
      "branch_staff",
      "al-thumama",
    ],
  ] as const) {
    await db.execute({
      sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
        VALUES (?,?,?,?,?,1,NULL,?,?)`,
      args: [userId, username, "x", role, branchId, now, now],
    });
    await db.execute({
      sql: `INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,?,?,?)`,
      args: [
        createHash("sha256").update(token).digest("hex"),
        userId,
        1,
        Date.now() + 3_600_000,
        now,
      ],
    });
  }
  manageRoute = await import("../src/app/api/admin/supervisor-pin/route");
  verifyRoute =
    await import("../src/app/api/admin/supervisor-pin/verify/route");
  approval = await import("../src/ordering/supervisor-approval");
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function auditActions(action: string) {
  const rows = (
    await db.execute({
      sql: "SELECT action FROM audit WHERE action=?",
      args: [action],
    })
  ).rows;
  return rows.length;
}

test("admin sets a PIN, staff cannot manage PINs, bad PINs are refused", async () => {
  installStaffCookie(ADMIN_TOKEN);
  const empty = (await (await manageRoute.GET()).json()) as {
    pins: { branchId: string; set: boolean }[];
  };
  assert.equal(empty.pins.length, 4);
  assert.ok(empty.pins.every((row) => row.set === false));

  installStaffCookie(STAFF_TOKEN);
  assert.equal(
    (
      await manageRoute.POST(
        post("http://localhost/api/admin/supervisor-pin", {
          branchId: "down-town",
          pin: "1234",
        }),
      )
    ).status,
    403,
  );
  assert.equal((await manageRoute.GET()).status, 403);

  installStaffCookie(ADMIN_TOKEN);
  for (const pin of ["123", "12345", "12a4", ""]) {
    const response = await manageRoute.POST(
      post("http://localhost/api/admin/supervisor-pin", {
        branchId: "down-town",
        pin,
      }),
    );
    assert.equal(response.status, 400, pin);
  }
  assert.equal(
    (
      await manageRoute.POST(
        post("http://localhost/api/admin/supervisor-pin", {
          branchId: "no-such-branch",
          pin: "1234",
        }),
      )
    ).status,
    400,
  );

  const set = await manageRoute.POST(
    post("http://localhost/api/admin/supervisor-pin", {
      branchId: "down-town",
      pin: "1234",
    }),
  );
  assert.equal(set.status, 200);
  const listed = (await (await manageRoute.GET()).json()) as {
    pins: { branchId: string; set: boolean }[];
  };
  assert.deepEqual(
    listed.pins.find((row) => row.branchId === "down-town"),
    { branchId: "down-town", name: "Down Town", set: true },
  );
  assert.ok(
    listed.pins
      .filter((row) => row.branchId !== "down-town")
      .every((row) => row.set === false),
  );
  const stored = (
    await db.execute({
      sql: "SELECT pin_hash FROM supervisor_pins WHERE branch_id=?",
      args: ["down-town"],
    })
  ).rows[0];
  assert.match(String(stored.pin_hash), /^scrypt\$/);
  assert.ok(!String(stored.pin_hash).includes("1234"));
  assert.equal(await auditActions("supervisor.pin_set"), 1);
});

test("verify issues a single-use token bound to action and actor", async () => {
  installStaffCookie(STAFF_TOKEN);
  const response = await verifyRoute.POST(
    post("http://localhost/api/admin/supervisor-pin/verify", {
      branchId: "down-town",
      pin: "1234",
      action: "discount",
    }),
  );
  assert.equal(
    response.status,
    200,
    JSON.stringify(await response.clone().json()),
  );
  const body = (await response.json()) as { token: string; expiresAt: number };
  assert.match(body.token, /^[0-9a-f]{48}$/);
  assert.ok(
    body.expiresAt > Date.now() &&
      body.expiresAt <= Date.now() + 10 * 60 * 1000 + 1000,
  );
  const stored = (
    await db.execute({ sql: "SELECT token_hash FROM supervisor_approvals" })
  ).rows;
  assert.equal(stored.length, 1);
  assert.ok(!String(stored[0].token_hash).includes(body.token));
  assert.equal(await auditActions("supervisor.approved"), 1);

  assert.equal(
    await approval.checkSupervisorApproval({
      token: body.token,
      action: "discount",
      branchId: "down-town",
      actor: "supervisor-staff",
    }),
    true,
  );
  await approval.consumeSupervisorApproval({
    token: body.token,
    action: "discount",
    branchId: "down-town",
    actor: "supervisor-staff",
  });
  assert.equal(
    await approval.checkSupervisorApproval({
      token: body.token,
      action: "discount",
      branchId: "down-town",
      actor: "supervisor-staff",
    }),
    false,
  );
  await assert.rejects(
    approval.consumeSupervisorApproval({
      token: body.token,
      action: "discount",
      branchId: "down-town",
      actor: "supervisor-staff",
    }),
    (error: { code: string }) => error.code === "APPROVAL_INVALID",
  );
});

test("approval binding: wrong action, order, branch or actor is refused", async () => {
  installStaffCookie(STAFF_TOKEN);
  const orderId = `SU-${randomUUID()}`;
  const response = await verifyRoute.POST(
    post("http://localhost/api/admin/supervisor-pin/verify", {
      branchId: "down-town",
      pin: "1234",
      action: "cancel",
      orderId,
    }),
  );
  assert.equal(response.status, 200);
  const { token } = (await response.json()) as { token: string };
  const base = {
    token,
    branchId: "down-town",
    actor: "supervisor-staff",
  } as const;
  await assert.rejects(
    approval.consumeSupervisorApproval({
      ...base,
      action: "discount",
      orderId,
    }),
    (error: { code: string }) => error.code === "APPROVAL_INVALID",
  );
  await assert.rejects(
    approval.consumeSupervisorApproval({
      ...base,
      action: "cancel",
      orderId: `SU-${randomUUID()}`,
    }),
    (error: { code: string }) => error.code === "APPROVAL_INVALID",
  );
  await assert.rejects(
    approval.consumeSupervisorApproval({
      ...base,
      action: "cancel",
      orderId,
      branchId: "al-thumama",
    }),
    (error: { code: string }) => error.code === "APPROVAL_INVALID",
  );
  await assert.rejects(
    approval.consumeSupervisorApproval({
      ...base,
      action: "cancel",
      orderId,
      actor: "supervisor-other",
    }),
    (error: { code: string }) => error.code === "APPROVAL_INVALID",
  );
  await assert.rejects(
    approval.consumeSupervisorApproval({
      action: "cancel",
      orderId,
      branchId: "down-town",
      actor: "supervisor-staff",
    }),
    (error: { code: string }) => error.code === "APPROVAL_REQUIRED",
  );
  await approval.consumeSupervisorApproval({
    ...base,
    action: "cancel",
    orderId,
  });
});

test("wrong PIN is refused and audited, no PIN set is a conflict, scope is enforced", async () => {
  installStaffCookie(STAFF_TOKEN);
  const wrong = await verifyRoute.POST(
    post("http://localhost/api/admin/supervisor-pin/verify", {
      branchId: "down-town",
      pin: "0000",
      action: "discount",
    }),
  );
  assert.equal(wrong.status, 401);
  assert.equal(((await wrong.json()) as { code: string }).code, "PIN_INVALID");
  assert.equal(await auditActions("supervisor.pin_failed"), 1);

  const unset = await verifyRoute.POST(
    post("http://localhost/api/admin/supervisor-pin/verify", {
      branchId: "al-thumama",
      pin: "1234",
      action: "discount",
    }),
  );
  assert.equal(unset.status, 403);
  assert.equal(((await unset.json()) as { code: string }).code, "FORBIDDEN");

  await assert.rejects(
    approval.verifySupervisorPin({
      branchId: "west-bay",
      pin: "1234",
      action: "discount",
      ctx: { actor: "supervisor-staff", ip: "10.0.0.8", userAgent: "test" },
      ip: "10.0.0.8",
    }),
    (error: { code: string }) => error.code === "PIN_NOT_SET",
  );

  installStaffCookie(ADMIN_TOKEN);
  const asAdmin = await verifyRoute.POST(
    post("http://localhost/api/admin/supervisor-pin/verify", {
      branchId: "down-town",
      pin: "1234",
      action: "discount",
    }),
  );
  assert.equal(asAdmin.status, 403);
});

test("five failures lock the PIN for fifteen minutes; the window expiry clears it", async () => {
  installStaffCookie(ADMIN_TOKEN);
  assert.equal(
    (
      await manageRoute.POST(
        post("http://localhost/api/admin/supervisor-pin", {
          branchId: "al-thumama",
          pin: "5678",
        }),
      )
    ).status,
    200,
  );
  const ctx = { actor: "supervisor-other", ip: "10.0.0.9", userAgent: "test" };
  const base = Date.now();
  for (let attempt = 0; attempt < 5; attempt++) {
    await assert.rejects(
      approval.verifySupervisorPin({
        branchId: "al-thumama",
        pin: "0000",
        action: "discount",
        ctx,
        ip: ctx.ip,
        now: base + attempt * 1000,
      }),
      (error: { code: string }) => error.code === "PIN_INVALID",
    );
  }
  await assert.rejects(
    approval.verifySupervisorPin({
      branchId: "al-thumama",
      pin: "5678",
      action: "discount",
      ctx,
      ip: ctx.ip,
      now: base + 6000,
    }),
    (error: { code: string }) => error.code === "PIN_LOCKED",
  );
  const issued = await approval.verifySupervisorPin({
    branchId: "al-thumama",
    pin: "5678",
    action: "discount",
    ctx,
    ip: ctx.ip,
    now: base + 16 * 60 * 1000,
  });
  assert.match(issued.token, /^[0-9a-f]{48}$/);
  // The success cleared the failure count, so one wrong PIN fails cleanly
  // instead of locking again.
  await assert.rejects(
    approval.verifySupervisorPin({
      branchId: "al-thumama",
      pin: "0000",
      action: "discount",
      ctx,
      ip: ctx.ip,
      now: base + 16 * 60 * 1000 + 11 * 60 * 1000,
    }),
    (error: { code: string }) => error.code === "PIN_INVALID",
  );
  await assert.rejects(
    approval.consumeSupervisorApproval({
      token: issued.token,
      action: "discount",
      branchId: "al-thumama",
      actor: "supervisor-other",
      now: base + 16 * 60 * 1000 + 11 * 60 * 1000,
    }),
    (error: { code: string }) => error.code === "APPROVAL_INVALID",
  );
});
