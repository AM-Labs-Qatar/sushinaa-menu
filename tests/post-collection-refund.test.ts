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
const ADMIN_TOKEN = "refund-admin-token";
const STAFF_TOKEN = "refund-staff-token";

let db: (typeof import("../src/cms/db"))["db"];
let createRoute: typeof import("../src/app/api/admin/orders/route");
let statusRoute: typeof import("../src/app/api/admin/orders/[id]/status/route");
let voidRoute: typeof import("../src/app/api/admin/orders/[id]/void/route");
let verifyRoute: typeof import("../src/app/api/admin/supervisor-pin/verify/route");
let openShift: (typeof import("../src/ordering/shifts"))["openShift"];
let closeShift: (typeof import("../src/ordering/shifts"))["closeShift"];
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
const selection = defaultSelection(dish);
const unit = Math.round(unitPrice(dish, selection) * 100);
const dtScope = { kind: "branch" as const, branchId: "down-town" as const };
const ctx = { actor: "refund-staff", ip: "127.0.0.1", userAgent: "test" };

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
  dir = mkdtempSync(join(tmpdir(), "sn-refund-"));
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
  await db.execute({
    sql: "INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)",
    args: [
      JSON.stringify({
        ...menu,
        branches: menu.branches.map((branch) => ({
          ...branch,
          hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
        })),
      }),
    ],
  });
  const now = new Date().toISOString();
  for (const [userId, username, token, role, branchId] of [
    ["US-refund-admin", "refund-admin", ADMIN_TOKEN, "admin", null],
    [
      "US-refund-staff",
      "refund-staff",
      STAFF_TOKEN,
      "branch_staff",
      "down-town",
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
  createRoute = await import("../src/app/api/admin/orders/route");
  statusRoute = await import("../src/app/api/admin/orders/[id]/status/route");
  voidRoute = await import("../src/app/api/admin/orders/[id]/void/route");
  verifyRoute =
    await import("../src/app/api/admin/supervisor-pin/verify/route");
  ({ openShift, closeShift } = await import("../src/ordering/shifts"));
  const approval = await import("../src/ordering/supervisor-approval");
  await approval.setSupervisorPin("down-town", "1234", {
    actor: "refund-admin",
    ip: null,
    userAgent: null,
  });
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function place(plate: string) {
  installStaffCookie(ADMIN_TOKEN);
  const response = await createRoute.POST(
    post("http://localhost/api/admin/orders", {
      branchId: "down-town",
      plate,
      instructions: "",
      idempotencyKey: randomUUID().replace(/-/g, ""),
      lines: [
        {
          dishId: dish!.id,
          selection,
          quantity: 1,
          note: "",
          expectedUnitMinor: unit,
        },
      ],
    }),
  );
  const body = (await response.json()) as { id?: string; code?: string };
  assert.equal(response.status, 201, JSON.stringify(body));
  return body.id!;
}

async function collect(id: string) {
  installStaffCookie(ADMIN_TOKEN);
  const response = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: "completed",
      expected: "preparing",
      tenders: [{ kind: "cash", amountMinor: unit }],
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
}

async function issueToken(action: string, orderId: string) {
  installStaffCookie(STAFF_TOKEN);
  const response = await verifyRoute.POST(
    post("http://localhost/api/admin/supervisor-pin/verify", {
      branchId: "down-town",
      pin: "1234",
      action,
      orderId,
    }),
  );
  const body = (await response.json()) as { token?: string; code?: string };
  assert.equal(response.status, 200, JSON.stringify(body));
  return body.token!;
}

test("admin can refund a completed order with a reason, and the audit log records it", async () => {
  const id = await place("REF1");
  await collect(id);
  installStaffCookie(ADMIN_TOKEN);
  const missing = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: "refunded",
      expected: "completed",
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(missing.status, 400);
  const response = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: "refunded",
      expected: "completed",
      reason: "staff_error",
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  const row = (
    await db.execute({
      sql: "SELECT status FROM orders WHERE id=?",
      args: [id],
    })
  ).rows[0];
  assert.equal(String(row.status), "refunded");
  const audit = (
    await db.execute({
      sql: `SELECT label, diff FROM audit WHERE entity_id=? AND action='order.status' ORDER BY id DESC LIMIT 1`,
      args: [id],
    })
  ).rows[0];
  assert.equal(String(audit.label), "staff_error");
  assert.equal(JSON.parse(String(audit.diff)).status.to, "refunded");
});

test("staff cannot refund or void a completed order without a supervisor PIN", async () => {
  const id = await place("REF2");
  await collect(id);
  installStaffCookie(STAFF_TOKEN);
  const refund = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: "refunded",
      expected: "completed",
      reason: "staff_error",
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(refund.status, 403);
  assert.equal(
    ((await refund.json()) as { code: string }).code,
    "APPROVAL_REQUIRED",
  );
  const voided = await voidRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/void`, {
      reason: "staff_error",
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(voided.status, 403);
  assert.equal(
    ((await voided.json()) as { code: string }).code,
    "APPROVAL_REQUIRED",
  );
  const row = (
    await db.execute({
      sql: "SELECT status, voided_at FROM orders WHERE id=?",
      args: [id],
    })
  ).rows[0];
  assert.equal(String(row.status), "completed");
  assert.equal(row.voided_at, null);
});

test("staff can refund a completed order with a supervisor PIN", async () => {
  const id = await place("REF3");
  await collect(id);
  const token = await issueToken("refund", id);
  installStaffCookie(STAFF_TOKEN);
  const response = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: "refunded",
      expected: "completed",
      reason: "customer_request",
      approvalToken: token,
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  const row = (
    await db.execute({
      sql: "SELECT status FROM orders WHERE id=?",
      args: [id],
    })
  ).rows[0];
  assert.equal(String(row.status), "refunded");
});

test("a completed refund is included in the open shift refund totals", async () => {
  const at = new Date();
  const shift = await openShift(
    dtScope,
    { branchId: "down-town", openingFloatMinor: 10000 },
    ctx,
    at,
  );
  const id = await place("REF4");
  await collect(id);
  installStaffCookie(ADMIN_TOKEN);
  const refund = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: "refunded",
      expected: "completed",
      reason: "duplicate",
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(refund.status, 200, JSON.stringify(await refund.json()));
  const closed = await closeShift(
    dtScope,
    shift.id,
    { countedCashMinor: 10000 + unit },
    ctx,
    new Date(at.getTime() + 120_000),
  );
  assert.equal(closed.summary?.refundCount, 1);
  assert.equal(closed.summary?.refundMinor, unit);
});

test("a cash refund of an order paid in an earlier shift comes out of the current shift expected cash", async () => {
  const wait = () => new Promise((resolve) => setTimeout(resolve, 5));
  await wait();
  const first = await openShift(
    dtScope,
    { branchId: "down-town", openingFloatMinor: 10000 },
    ctx,
    new Date(),
  );
  await wait();
  const id = await place("REF5");
  await collect(id);
  await wait();
  const closedFirst = await closeShift(
    dtScope,
    first.id,
    { countedCashMinor: 10000 + unit },
    ctx,
    new Date(),
  );
  assert.equal(closedFirst.summary?.expectedCashMinor, 10000 + unit);
  assert.equal(closedFirst.summary?.overShortMinor, 0);

  await wait();
  const second = await openShift(
    dtScope,
    { branchId: "down-town", openingFloatMinor: 10000 + unit },
    ctx,
    new Date(),
  );
  await wait();
  installStaffCookie(ADMIN_TOKEN);
  const refund = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: "refunded",
      expected: "completed",
      reason: "customer_request",
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(refund.status, 200, JSON.stringify(await refund.json()));
  const closedSecond = await closeShift(
    dtScope,
    second.id,
    { countedCashMinor: 10000 },
    ctx,
    new Date(Date.now() + 60_000),
  );
  assert.equal(closedSecond.summary?.refundMinor, unit);
  assert.equal(closedSecond.summary?.expectedCashMinor, 10000);
  assert.equal(closedSecond.summary?.overShortMinor, 0);
});
