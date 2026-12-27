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
const ADMIN_TOKEN = "supervisor-gates-admin-token";
const STAFF_TOKEN = "supervisor-gates-staff-token";
const OTHER_STAFF_TOKEN = "supervisor-gates-other-staff-token";

let db: (typeof import("../src/cms/db"))["db"];
let createRoute: typeof import("../src/app/api/admin/orders/route");
let statusRoute: typeof import("../src/app/api/admin/orders/[id]/status/route");
let menuRoute: typeof import("../src/app/api/admin/menu/route");
let couponsRoute: typeof import("../src/app/api/admin/coupons/route");
let verifyRoute: typeof import("../src/app/api/admin/supervisor-pin/verify/route");
let approval: typeof import("../src/ordering/supervisor-approval");
let dir: string;

const baseMenu = menuSchema.parse(
  JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
);
const menu = {
  ...baseMenu,
  branches: baseMenu.branches.map((branch) =>
    branch.slug === "down-town" || branch.slug === "al-thumama"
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
const stored = {
  ...menu,
  branches: menu.branches.map((branch) => ({
    ...branch,
    hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
  })),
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

function installStaffCookie(token: string) {
  const headers = nodeRequire("next/headers") as { cookies: unknown };
  headers.cookies = async () => ({
    get: (name: string) =>
      name === "sushinaa-admin" ? { value: token } : undefined,
  });
}

function post(url: string, body: unknown, headers?: Record<string, string>) {
  return new Request(url, {
    method: "POST",
    headers: {
      origin: "http://localhost",
      host: "localhost",
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function get(url: string, headers?: Record<string, string>) {
  return new Request(url, { headers });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sn-gates-"));
  process.env.CMS_DATABASE_URL = `file:${join(dir, "test.db")}`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "preview";
  delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  installStaffCookie(ADMIN_TOKEN);
  // The menu route revalidates the cache tag on save; outside Next that is a no-op here.
  (nodeRequire("next/cache") as { revalidateTag: unknown }).revalidateTag =
    () => {};
  const repository = await import("../src/ordering/checkout/repository");
  await repository.initOrders();
  ({ db } = await import("../src/cms/db"));
  await db.execute({
    sql: "INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)",
    args: [JSON.stringify(stored)],
  });
  const now = new Date().toISOString();
  for (const [userId, username, token, role, branchId] of [
    ["US-gates-admin", "gates-admin", ADMIN_TOKEN, "admin", null],
    ["US-gates-staff", "gates-staff", STAFF_TOKEN, "branch_staff", "down-town"],
    [
      "US-gates-other",
      "gates-other",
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
  createRoute = await import("../src/app/api/admin/orders/route");
  statusRoute = await import("../src/app/api/admin/orders/[id]/status/route");
  menuRoute = await import("../src/app/api/admin/menu/route");
  couponsRoute = await import("../src/app/api/admin/coupons/route");
  verifyRoute =
    await import("../src/app/api/admin/supervisor-pin/verify/route");
  approval = await import("../src/ordering/supervisor-approval");
  await approval.setSupervisorPin("down-town", "1234", {
    actor: "gates-admin",
    ip: null,
    userAgent: null,
  });
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function place(branchId: string, plate: string) {
  installStaffCookie(ADMIN_TOKEN);
  const response = await createRoute.POST(
    post("http://localhost/api/admin/orders", {
      branchId,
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

async function issueToken(action: string, orderId?: string) {
  installStaffCookie(STAFF_TOKEN);
  const response = await verifyRoute.POST(
    post("http://localhost/api/admin/supervisor-pin/verify", {
      branchId: "down-town",
      pin: "1234",
      action,
      ...(orderId ? { orderId } : {}),
    }),
  );
  const body = (await response.json()) as { token?: string; code?: string };
  assert.equal(response.status, 200, JSON.stringify(body));
  return body.token!;
}

test("staff cancel needs a cancel approval; admin cancels directly", async () => {
  const id = await place("down-town", "GATE-CANCEL-1");
  installStaffCookie(STAFF_TOKEN);
  const noToken = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: "cancelled",
      expected: "preparing",
      reason: "customer_request",
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(noToken.status, 403);
  assert.equal(
    ((await noToken.json()) as { code: string }).code,
    "APPROVAL_REQUIRED",
  );

  const wrongAction = await issueToken("discount", id);
  const wrong = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: "cancelled",
      expected: "preparing",
      reason: "customer_request",
      approvalToken: wrongAction,
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(wrong.status, 403);
  assert.equal(
    ((await wrong.json()) as { code: string }).code,
    "APPROVAL_INVALID",
  );

  const token = await issueToken("cancel", id);
  const ok = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: "cancelled",
      expected: "preparing",
      reason: "customer_request",
      approvalToken: token,
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
  const row = (
    await db.execute({
      sql: "SELECT status FROM orders WHERE id=?",
      args: [id],
    })
  ).rows[0];
  assert.equal(String(row.status), "cancelled");

  const adminId = await place("down-town", "GATE-CANCEL-2");
  installStaffCookie(ADMIN_TOKEN);
  const admin = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${adminId}/status`, {
      to: "cancelled",
      expected: "preparing",
      reason: "customer_request",
    }),
    { params: Promise.resolve({ id: adminId }) },
  );
  assert.equal(admin.status, 200);
});

test("view-all-branches approval widens the list read and is not consumed by reads", async () => {
  const own = await place("down-town", "GATE-LIST-1");
  const other = await place("al-thumama", "GATE-LIST-2");
  installStaffCookie(STAFF_TOKEN);
  const scoped = (await (
    await createRoute.GET(get("http://localhost/api/admin/orders"))
  ).json()) as { rows: { id: string }[] };
  const scopedIds = scoped.rows.map((row) => row.id);
  assert.ok(scopedIds.includes(own));
  assert.ok(!scopedIds.includes(other));

  const token = await issueToken("view_all_branches");
  const widened = (await (
    await createRoute.GET(
      get("http://localhost/api/admin/orders", {
        "x-supervisor-approval": token,
      }),
    )
  ).json()) as { rows: { id: string }[] };
  const widenedIds = widened.rows.map((row) => row.id);
  assert.ok(widenedIds.includes(own));
  assert.ok(widenedIds.includes(other));
  // Reads do not consume: the same token widens a second list read.
  const again = (await (
    await createRoute.GET(
      get("http://localhost/api/admin/orders", {
        "x-supervisor-approval": token,
      }),
    )
  ).json()) as { rows: { id: string }[] };
  const againIds = again.rows.map((row) => row.id);
  assert.ok(againIds.includes(own));
  assert.ok(againIds.includes(other));

  await approval.consumeSupervisorApproval({
    token,
    action: "view_all_branches",
    branchId: "down-town",
    actor: "gates-staff",
  });
  const spent = (await (
    await createRoute.GET(
      get("http://localhost/api/admin/orders", {
        "x-supervisor-approval": token,
      }),
    )
  ).json()) as { rows: { id: string }[] };
  const spentIds = spent.rows.map((row) => row.id);
  assert.ok(spentIds.includes(own));
  assert.ok(!spentIds.includes(other));
});

test("staff menu save needs a menu_edit approval; admin saves directly", async () => {
  async function revision() {
    return Number(
      (await db.execute({ sql: "SELECT revision FROM menu WHERE id=1" }))
        .rows[0].revision,
    );
  }
  installStaffCookie(STAFF_TOKEN);
  const noToken = await menuRoute.PUT(
    post("http://localhost/api/admin/menu", {
      menu: stored,
      revision: await revision(),
    }),
  );
  assert.equal(noToken.status, 403);
  assert.equal(
    ((await noToken.json()) as { error: string }).error,
    "Forbidden",
  );

  const wrongAction = await issueToken("discount");
  const wrong = await menuRoute.PUT(
    post(
      "http://localhost/api/admin/menu",
      { menu: stored, revision: await revision() },
      { "x-supervisor-approval": wrongAction },
    ),
  );
  assert.equal(wrong.status, 403);
  assert.equal(
    ((await wrong.json()) as { error: string }).error,
    "APPROVAL_INVALID",
  );

  const token = await issueToken("menu_edit");
  const ok = await menuRoute.PUT(
    post(
      "http://localhost/api/admin/menu",
      { menu: stored, revision: await revision() },
      { "x-supervisor-approval": token },
    ),
  );
  assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
  assert.equal(await revision(), 2);

  installStaffCookie(ADMIN_TOKEN);
  const admin = await menuRoute.PUT(
    post("http://localhost/api/admin/menu", {
      menu: stored,
      revision: await revision(),
    }),
  );
  assert.equal(admin.status, 200);
  assert.equal(await revision(), 3);
});

test("staff coupon creation needs a coupon_generate approval; generating a code does not spend it", async () => {
  const expiresAt = new Date(
    Date.now() + 7 * 24 * 60 * 60 * 1000,
  ).toISOString();
  installStaffCookie(STAFF_TOKEN);
  const noToken = await couponsRoute.POST(
    post("http://localhost/api/admin/coupons", {
      code: "GATE10",
      kind: "percent",
      value: "10",
      expiresAt,
    }),
  );
  assert.equal(noToken.status, 403);

  const wrongAction = await issueToken("discount");
  const wrong = await couponsRoute.POST(
    post(
      "http://localhost/api/admin/coupons",
      { code: "GATE10", kind: "percent", value: "10", expiresAt },
      { "x-supervisor-approval": wrongAction },
    ),
  );
  assert.equal(wrong.status, 403);
  assert.equal(
    ((await wrong.json()) as { code: string }).code,
    "APPROVAL_INVALID",
  );

  const token = await issueToken("coupon_generate");
  const generated = await couponsRoute.POST(
    post(
      "http://localhost/api/admin/coupons",
      { generate: true },
      { "x-supervisor-approval": token },
    ),
  );
  assert.equal(
    generated.status,
    200,
    JSON.stringify(await generated.clone().json()),
  );
  const created = await couponsRoute.POST(
    post(
      "http://localhost/api/admin/coupons",
      { code: "GATE10", kind: "percent", value: "10", expiresAt },
      { "x-supervisor-approval": token },
    ),
  );
  assert.equal(
    created.status,
    201,
    JSON.stringify(await created.clone().json()),
  );
  const row = (
    await db.execute({
      sql: "SELECT status FROM coupons WHERE code=?",
      args: ["GATE10"],
    })
  ).rows[0];
  assert.equal(String(row.status), "available");

  installStaffCookie(ADMIN_TOKEN);
  const admin = await couponsRoute.POST(
    post("http://localhost/api/admin/coupons", {
      code: "GATEADMIN",
      kind: "percent",
      value: "5",
      expiresAt,
    }),
  );
  assert.equal(admin.status, 201);
});
