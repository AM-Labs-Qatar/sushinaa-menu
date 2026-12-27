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
const ADMIN_TOKEN = "staff-coupon-admin-token";
const STAFF_TOKEN = "staff-coupon-staff-token";

let db: (typeof import("../src/cms/db"))["db"];
let createRoute: typeof import("../src/app/api/admin/orders/route");
let statusRoute: typeof import("../src/app/api/admin/orders/[id]/status/route");
let voidRoute: typeof import("../src/app/api/admin/orders/[id]/void/route");
let coupons: typeof import("../src/ordering/coupons/repository");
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
if (unit <= 1) throw new Error("fixture dish price too small for a coupon");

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
  dir = mkdtempSync(join(tmpdir(), "sn-staffcoupon-"));
  process.env.CMS_DATABASE_URL = "file:" + join(dir, "staff-coupon.db");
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
    ["US-staffcoupon-admin", "staffcoupon-admin", ADMIN_TOKEN, "admin", null],
    [
      "US-staffcoupon-staff",
      "staffcoupon-staff",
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
  coupons = await import("../src/ordering/coupons/repository");
  await coupons.createCoupon({
    code: "STAFF10",
    kind: "percent",
    value: 10,
    expiresAt: "2027-12-01T00:00:00.000Z",
  });
  await coupons.createCoupon({
    code: "STAFF5",
    kind: "amount",
    value: 500,
    expiresAt: "2027-12-01T00:00:00.000Z",
  });
  await coupons.createCoupon({
    code: "IDEMP5",
    kind: "amount",
    value: 500,
    expiresAt: "2027-12-01T00:00:00.000Z",
  });
  await coupons.createCoupon({
    code: "IDEMP10",
    kind: "percent",
    value: 10,
    expiresAt: "2027-12-01T00:00:00.000Z",
  });
  await coupons.createCoupon({
    code: "VOID10",
    kind: "percent",
    value: 10,
    expiresAt: "2027-12-01T00:00:00.000Z",
  });
  await coupons.createCoupon({
    code: "OLD1",
    kind: "percent",
    value: 10,
    expiresAt: "2026-01-01T00:00:00.000Z",
  });
  createRoute = await import("../src/app/api/admin/orders/route");
  statusRoute = await import("../src/app/api/admin/orders/[id]/status/route");
  voidRoute = await import("../src/app/api/admin/orders/[id]/void/route");
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function punch(
  plate: string,
  couponCode = "",
  key = randomUUID().replace(/-/g, ""),
  phone = "",
) {
  const response = await createRoute.POST(
    post("http://localhost/api/admin/orders", {
      branchId: "down-town",
      plate,
      phone,
      instructions: "",
      couponCode,
      idempotencyKey: key,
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
  return {
    response,
    body: (await response.json()) as {
      id?: string;
      totalMinor?: number;
      code?: string;
      reused?: boolean;
    },
  };
}

async function couponRow(code: string) {
  const row = (
    await db.execute({
      sql: "SELECT status, held_order_id, redeemed_order_id FROM coupons WHERE code=?",
      args: [code],
    })
  ).rows[0];
  return row
    ? {
        status: String(row.status),
        heldOrderId: row.held_order_id as string | null,
        redeemedOrderId: row.redeemed_order_id as string | null,
      }
    : null;
}

async function orderSnapshot(id: string) {
  const row = (
    await db.execute({
      sql: "SELECT snapshot, total_minor FROM orders WHERE id=?",
      args: [id],
    })
  ).rows[0];
  return {
    snapshot: JSON.parse(String(row.snapshot)) as {
      coupon?: { code: string; discountMinor: number };
    },
    totalMinor: Number(row.total_minor),
  };
}

test("staff punch with a percent coupon reduces the total, attaches the snapshot, and holds the code", async () => {
  const { response, body } = await punch("Q10001", "STAFF10");
  assert.equal(response.status, 201, JSON.stringify(body));
  const discount = Math.round((unit * 10) / 100);
  assert.equal(body.totalMinor, unit - discount);
  const { snapshot, totalMinor } = await orderSnapshot(body.id!);
  assert.equal(totalMinor, unit - discount);
  assert.equal(snapshot.coupon?.code, "STAFF10");
  assert.equal(snapshot.coupon?.discountMinor, discount);
  const row = await couponRow("STAFF10");
  assert.equal(row?.status, "held");
  assert.equal(row?.heldOrderId, body.id);
});

test("staff punch with an unknown, expired, or malformed code is refused", async () => {
  for (const [code, expected] of [
    ["NOPE99", "NOT_FOUND"],
    ["OLD1", "EXPIRED"],
    ["x", "INVALID_CODE"],
  ] as const) {
    const { response, body } = await punch("Q10002", code);
    assert.equal(response.status, 409, JSON.stringify(body));
    assert.equal(body.code, expected);
  }
});

test("a held coupon cannot be punched twice, and collecting redeems it", async () => {
  const first = await punch("Q10003", "STAFF5");
  assert.equal(first.response.status, 201, JSON.stringify(first.body));
  const second = await punch("Q10004", "STAFF5");
  assert.equal(second.response.status, 409);
  assert.equal(second.body.code, "UNAVAILABLE");
  const discount = 500;
  const response = await statusRoute.POST(
    post(`http://localhost/api/admin/orders/${first.body.id}/status`, {
      to: "completed",
      expected: "preparing",
      tenders: [{ kind: "cash", amountMinor: unit - discount }],
    }),
    { params: Promise.resolve({ id: first.body.id! }) },
  );
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  const row = await couponRow("STAFF5");
  assert.equal(row?.status, "redeemed");
  assert.equal(row?.redeemedOrderId, first.body.id);
});

test("voiding a coupon order frees the code for the next punch", async () => {
  const first = await punch("Q10005", "VOID10");
  assert.equal(first.response.status, 201, JSON.stringify(first.body));
  const response = await voidRoute.POST(
    post(`http://localhost/api/admin/orders/${first.body.id}/void`, {
      reason: "duplicate",
    }),
    { params: Promise.resolve({ id: first.body.id! }) },
  );
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  const row = await couponRow("VOID10");
  assert.equal(row?.status, "available");
  assert.equal(row?.heldOrderId, null);
  const second = await punch("Q10006", "VOID10");
  assert.equal(second.response.status, 201, JSON.stringify(second.body));
});

test("same idempotency key and coupon replays the original order; a different code conflicts", async () => {
  const key = randomUUID().replace(/-/g, "");
  const first = await punch("Q10007", "IDEMP5", key);
  assert.equal(first.response.status, 201, JSON.stringify(first.body));
  const replay = await punch("Q10007", "IDEMP5", key);
  assert.equal(replay.response.status, 200);
  assert.equal(replay.body.id, first.body.id);
  assert.equal(replay.body.reused, true);
  const changed = await punch("Q10007", "IDEMP10", key);
  assert.equal(changed.response.status, 409);
  assert.equal(changed.body.code, "CONFLICT");
});

test("staff punch accepts a multi-use POS code twice and honours one use per phone", async () => {
  await coupons.createCoupon({
    code: "POSMANY",
    kind: "amount",
    value: 100,
    expiresAt: "2027-12-01T00:00:00.000Z",
    usageMode: "multi",
    channels: "pos",
    onePerCustomer: true,
  });
  const first = await punch(
    "Q10008",
    "POSMANY",
    randomUUID().replace(/-/g, ""),
    "55551234",
  );
  assert.equal(first.response.status, 201, JSON.stringify(first.body));
  const again = await punch(
    "Q10009",
    "POSMANY",
    randomUUID().replace(/-/g, ""),
    "55551234",
  );
  assert.equal(again.response.status, 409);
  assert.equal(again.body.code, "ALREADY_USED_BY_CUSTOMER");
  const other = await punch(
    "Q10010",
    "POSMANY",
    randomUUID().replace(/-/g, ""),
    "66661234",
  );
  assert.equal(other.response.status, 201, JSON.stringify(other.body));
  const online = await coupons.createCoupon({
    code: "WEBONLY",
    kind: "amount",
    value: 100,
    expiresAt: "2027-12-01T00:00:00.000Z",
    usageMode: "multi",
    channels: "online",
  });
  const blocked = await punch("Q10011", online.code);
  assert.equal(blocked.response.status, 409);
  assert.equal(blocked.body.code, "CHANNEL_NOT_ELIGIBLE");
});
