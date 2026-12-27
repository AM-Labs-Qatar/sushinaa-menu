import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareTestDb } from "./helpers/test-db";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { menuSchema } from "../src/cms/schema";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import { withOrderingMode } from "../src/branches/ordering-modes";

const nodeRequire = createRequire(import.meta.url);
const TOKEN = "punch-http-token";

let createStaffOrder: typeof import("../src/ordering/staff-create").createStaffOrder;
let createRoute: typeof import("../src/app/api/admin/orders/route");
let db: (typeof import("../src/cms/db"))["db"];
let dir: string;

function installStaffCookie(token: string) {
  const headers = nodeRequire("next/headers") as { cookies: unknown };
  headers.cookies = async () => ({
    get: (name: string) =>
      name === "sushinaa-admin" ? { value: token } : undefined,
  });
}

const ctx = { actor: "punch-staff", ip: null, userAgent: null };
const admin = { kind: "all" as const };
const at = new Date("2026-10-23T15:00:00+03:00");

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
    d.kind.type === "simple",
)!;
const selection = defaultSelection(dish);
const unit = Math.round(unitPrice(dish, selection) * 100);

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sn-staff-idem-"));
  process.env.CMS_DATABASE_URL = `file:${dir}/orders.db`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "preview";
  delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  installStaffCookie(TOKEN);
  const repository = await import("../src/ordering/checkout/repository");
  await repository.initOrders();
  ({ db } = await import("../src/cms/db"));
  ({ createStaffOrder } = await import("../src/ordering/staff-create"));
  createRoute = await import("../src/app/api/admin/orders/route");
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
  await db.execute({
    sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
      VALUES (?,?,?,?,?,1,NULL,?,?)`,
    args: ["US-punch", "punch-http", "x", "admin", null, now, now],
  });
  await db.execute({
    sql: `INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,?,?,?)`,
    args: [
      createHash("sha256").update(TOKEN).digest("hex"),
      "US-punch",
      1,
      Date.now() + 3_600_000,
      now,
    ],
  });
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test("retry after lost response: same staff idempotency key twice gives one order and one kitchen ticket", async () => {
  const key = randomUUID().replace(/-/g, "").slice(0, 32);
  const input = {
    branchId: "down-town" as const,
    plate: "Q88888",
    phone: "",
    instructions: "",
    couponCode: "",
    idempotencyKey: key,
    lines: [
      {
        dishId: dish.id,
        selection,
        quantity: 1,
        note: "",
        expectedUnitMinor: unit,
      },
    ],
  };
  const first = await createStaffOrder(
    input,
    menu,
    1,
    admin,
    ctx,
    "punch-staff",
    at,
  );
  const second = await createStaffOrder(
    input,
    menu,
    1,
    admin,
    ctx,
    "punch-staff",
    at,
  );
  assert.equal(first.id, second.id);
  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.equal(
    Number(
      (
        await db.execute({
          sql: "SELECT COUNT(*) AS n FROM orders WHERE idempotency_key=?",
          args: [key],
        })
      ).rows[0].n,
    ),
    1,
  );
  assert.equal(
    Number(
      (
        await db.execute({
          sql: "SELECT COUNT(*) AS n FROM order_outbox WHERE order_id=? AND event='order.placed'",
          args: [first.id],
        })
      ).rows[0].n,
    ),
    1,
  );
});

test("same key after the ticket leaves preparing still returns the original order", async () => {
  const key = randomUUID().replace(/-/g, "").slice(0, 32);
  const input = {
    branchId: "down-town" as const,
    plate: "Q66666",
    phone: "",
    instructions: "",
    couponCode: "",
    idempotencyKey: key,
    lines: [
      {
        dishId: dish.id,
        selection,
        quantity: 1,
        note: "",
        expectedUnitMinor: unit,
      },
    ],
  };
  const first = await createStaffOrder(
    input,
    menu,
    1,
    admin,
    ctx,
    "punch-staff",
    at,
  );
  await db.execute({
    sql: "UPDATE orders SET status='completed', paid_at=?, updated_at=? WHERE id=?",
    args: [at.toISOString(), at.toISOString(), first.id],
  });
  const second = await createStaffOrder(
    input,
    menu,
    1,
    admin,
    ctx,
    "punch-staff",
    at,
  );
  assert.equal(second.id, first.id);
  assert.equal(second.reused, true);
  assert.equal(second.status, "completed");
  assert.equal(
    Number(
      (
        await db.execute({
          sql: "SELECT COUNT(*) AS n FROM orders WHERE idempotency_key=?",
          args: [key],
        })
      ).rows[0].n,
    ),
    1,
  );
});

test("same staff key with a different plate is rejected and keeps the one kitchen ticket", async () => {
  const key = randomUUID().replace(/-/g, "").slice(0, 32);
  const input = {
    branchId: "down-town" as const,
    plate: "Q77777",
    phone: "",
    instructions: "",
    couponCode: "",
    idempotencyKey: key,
    lines: [
      {
        dishId: dish.id,
        selection,
        quantity: 1,
        note: "",
        expectedUnitMinor: unit,
      },
    ],
  };
  const first = await createStaffOrder(
    input,
    menu,
    1,
    admin,
    ctx,
    "punch-staff",
    at,
  );
  await assert.rejects(
    createStaffOrder(
      { ...input, plate: "Q77778" },
      menu,
      1,
      admin,
      ctx,
      "punch-staff",
      at,
    ),
    (e: unknown) => e instanceof Error && e.message === "CONFLICT",
  );
  assert.equal(
    Number(
      (
        await db.execute({
          sql: "SELECT COUNT(*) AS n FROM orders WHERE idempotency_key=?",
          args: [key],
        })
      ).rows[0].n,
    ),
    1,
  );
  assert.equal(
    Number(
      (
        await db.execute({
          sql: "SELECT COUNT(*) AS n FROM order_outbox WHERE order_id=? AND event='order.placed'",
          args: [first.id],
        })
      ).rows[0].n,
    ),
    1,
  );
});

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

test("replaying a staff punch over HTTP returns the original ticket with 200", async () => {
  const key = randomUUID().replace(/-/g, "");
  const body = {
    branchId: "down-town",
    plate: "HTTP1",
    instructions: "",
    couponCode: "",
    idempotencyKey: key,
    lines: [
      {
        dishId: dish.id,
        selection,
        quantity: 1,
        note: "",
        expectedUnitMinor: unit,
      },
    ],
  };
  const firstResponse = await createRoute.POST(
    post("http://localhost/api/admin/orders", body),
  );
  const first = (await firstResponse.json()) as {
    id?: string;
    reused?: boolean;
    code?: string;
  };
  assert.equal(firstResponse.status, 201, JSON.stringify(first));
  assert.equal(first.reused, false);
  const secondResponse = await createRoute.POST(
    post("http://localhost/api/admin/orders", body),
  );
  const second = (await secondResponse.json()) as {
    id?: string;
    reused?: boolean;
    code?: string;
  };
  assert.equal(secondResponse.status, 200, JSON.stringify(second));
  assert.equal(second.reused, true);
  assert.equal(typeof first.id, "string");
  assert.equal(second.id, first.id);
  const orderId = first.id as string;
  assert.equal(
    Number(
      (
        await db.execute({
          sql: "SELECT COUNT(*) AS n FROM orders WHERE idempotency_key=?",
          args: [key],
        })
      ).rows[0].n,
    ),
    1,
  );
  assert.equal(
    Number(
      (
        await db.execute({
          sql: "SELECT COUNT(*) AS n FROM order_outbox WHERE order_id=? AND event='order.placed'",
          args: [orderId],
        })
      ).rows[0].n,
    ),
    1,
  );
});

test("cross-branch staff punch is refused", async () => {
  const key = randomUUID().replace(/-/g, "").slice(0, 32);
  const scoped = { kind: "branch" as const, branchId: "al-khor" as const };
  await assert.rejects(
    createStaffOrder(
      {
        branchId: "down-town",
        plate: "Q11111",
        phone: "",
        instructions: "",
        couponCode: "",
        idempotencyKey: key,
        lines: [
          {
            dishId: dish.id,
            selection,
            quantity: 1,
            note: "",
            expectedUnitMinor: unit,
          },
        ],
      },
      menu,
      1,
      scoped,
      ctx,
      "other-staff",
      at,
    ),
    (e: unknown) => e instanceof Error && e.message === "FORBIDDEN",
  );
});
