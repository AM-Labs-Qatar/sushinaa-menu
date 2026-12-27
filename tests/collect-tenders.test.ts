import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { createClient } from "@libsql/client";
import { menuSchema } from "../src/cms/schema";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import { withOrderingMode } from "../src/branches/ordering-modes";
import { prepareTestDb } from "./helpers/test-db";
import { statusBody } from "../src/ordering/contracts";

const nodeRequire = createRequire(import.meta.url);
const TOKEN = "collect-staff-token";

let db: (typeof import("../src/cms/db"))["db"];
let createRoute: typeof import("../src/app/api/admin/orders/route");
let statusRoute: typeof import("../src/app/api/admin/orders/[id]/status/route");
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

type SqlExec = (
  this: unknown,
  stmt: unknown,
  args?: unknown,
) => Promise<unknown>;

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
  dir = mkdtempSync(join(tmpdir(), "sn-collect-"));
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
    args: ["US-collect", "collect-staff", "x", "admin", null, now, now],
  });
  await db.execute({
    sql: `INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,?,?,?)`,
    args: [
      createHash("sha256").update(TOKEN).digest("hex"),
      "US-collect",
      1,
      Date.now() + 3_600_000,
      now,
    ],
  });
  createRoute = await import("../src/app/api/admin/orders/route");
  statusRoute = await import("../src/app/api/admin/orders/[id]/status/route");
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function place(plate: string) {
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
  const body = (await response.json()) as {
    id?: string;
    totalMinor?: number;
    code?: string;
  };
  assert.equal(response.status, 201, JSON.stringify(body));
  assert.equal(typeof body.id, "string");
  assert.equal(body.totalMinor, unit);
  return { id: body.id!, totalMinor: unit };
}

function collect(
  id: string,
  tenders: {
    kind: "cash" | "card" | "sadad_app";
    amountMinor: number;
    cardLast4?: string;
  }[],
) {
  return statusRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/status`, {
      to: "completed",
      expected: "preparing",
      tenders,
    }),
    { params: Promise.resolve({ id }) },
  );
}

async function orderRow(id: string) {
  return (
    await db.execute({
      sql: "SELECT status, paid_at, total_minor, payment_method FROM orders WHERE id=?",
      args: [id],
    })
  ).rows[0];
}

/** Change total_minor after transitionOrder has read it and before the conditional UPDATE. */
async function amendTotalAfterCollectRead<T>(
  orderId: string,
  nextTotal: number,
  run: () => Promise<T>,
): Promise<T> {
  const probe = createClient({ url: ":memory:" });
  const proto = Object.getPrototypeOf(probe) as { execute: SqlExec };
  const original = proto.execute;
  let armed = true;
  proto.execute = async function (
    this: unknown,
    stmt: unknown,
    args?: unknown,
  ) {
    const result = await original.call(this, stmt, args);
    const sql =
      stmt && typeof stmt === "object" && "sql" in stmt ? String(stmt.sql) : "";
    const bound =
      stmt &&
      typeof stmt === "object" &&
      "args" in stmt &&
      Array.isArray(stmt.args)
        ? stmt.args
        : [];
    if (
      armed &&
      sql.startsWith("SELECT total_minor, payment_method, paid_at") &&
      bound[0] === orderId
    ) {
      armed = false;
      await original.call(this, {
        sql: "UPDATE orders SET total_minor=? WHERE id=?",
        args: [nextTotal, orderId],
      });
    }
    return result;
  };
  try {
    return await run();
  } finally {
    proto.execute = original;
    await probe.close();
  }
}

test("statusBody allows an empty tender list", () => {
  assert.equal(
    statusBody.safeParse({
      to: "completed",
      expected: "preparing",
      tenders: [],
    }).success,
    true,
  );
  assert.equal(
    statusBody.safeParse({
      to: "completed",
      expected: "preparing",
      tenders: [
        { kind: "cash", amountMinor: 1 },
        { kind: "card", amountMinor: 1 },
        { kind: "cash", amountMinor: 1 },
      ],
    }).success,
    false,
  );
});

test("zero-due staff collect with empty tenders returns 200", async () => {
  const placed = await place("ZERO1");
  await db.execute({
    sql: "UPDATE orders SET total_minor=? WHERE id=?",
    args: [0, placed.id],
  });
  const response = await collect(placed.id, []);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  const row = await orderRow(placed.id);
  assert.equal(String(row.status), "completed");
  assert.equal(Number(row.total_minor), 0);
  assert.equal(String(row.payment_method), "cash");
  assert.equal(typeof row.paid_at, "string");
  assert.equal(
    Number(
      (
        await db.execute({
          sql: "SELECT COUNT(*) AS n FROM order_tenders WHERE order_id=?",
          args: [placed.id],
        })
      ).rows[0].n,
    ),
    0,
  );
});

test("staff collect with an amount due and empty tenders returns 400", async () => {
  const placed = await place("DUE1");
  const response = await collect(placed.id, []);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { code: "INVALID_TENDER" });
  const row = await orderRow(placed.id);
  assert.equal(String(row.status), "preparing");
  assert.equal(row.paid_at, null);
  assert.equal(Number(row.total_minor), unit);
});

test("staff collect returns 409 when the total changes after it was read", async () => {
  const placed = await place("STALE1");
  const nextTotal = placed.totalMinor + 100;
  const response = await amendTotalAfterCollectRead(placed.id, nextTotal, () =>
    collect(placed.id, [{ kind: "cash", amountMinor: placed.totalMinor }]),
  );
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { code: "STALE_STATUS" });
  const row = await orderRow(placed.id);
  assert.equal(String(row.status), "preparing");
  assert.equal(row.paid_at, null);
  assert.equal(Number(row.total_minor), nextTotal);
});

test("staff collect by card stores the last 4 digits", async () => {
  const placed = await place("CARD1");
  const response = await collect(placed.id, [
    { kind: "card", amountMinor: unit, cardLast4: "9876" },
  ]);
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  const row = await orderRow(placed.id);
  assert.equal(String(row.payment_method), "card");
  const tenders = (
    await db.execute({
      sql: "SELECT kind, amount_minor, card_last4 FROM order_tenders WHERE order_id=?",
      args: [placed.id],
    })
  ).rows;
  assert.deepEqual(
    tenders.map((r) => ({
      kind: String(r.kind),
      amountMinor: Number(r.amount_minor),
      cardLast4: String(r.card_last4),
    })),
    [{ kind: "card", amountMinor: unit, cardLast4: "9876" }],
  );
});

test("staff collect by card without the last 4 digits returns 400", async () => {
  const placed = await place("CARD2");
  const response = await collect(placed.id, [
    { kind: "card", amountMinor: unit },
  ]);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { code: "INVALID_TENDER" });
  const row = await orderRow(placed.id);
  assert.equal(String(row.status), "preparing");
  assert.equal(row.paid_at, null);
});

test("staff collect split stores the last 4 digits on the card line only", async () => {
  const placed = await place("SPLIT1");
  const cash = Math.floor(unit / 2);
  const response = await collect(placed.id, [
    { kind: "cash", amountMinor: cash },
    { kind: "card", amountMinor: unit - cash, cardLast4: "4242" },
  ]);
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  const row = await orderRow(placed.id);
  assert.equal(String(row.payment_method), "split");
  const tenders = (
    await db.execute({
      sql: "SELECT kind, amount_minor, card_last4 FROM order_tenders WHERE order_id=? ORDER BY kind",
      args: [placed.id],
    })
  ).rows;
  assert.deepEqual(
    tenders.map((r) => ({
      kind: String(r.kind),
      amountMinor: Number(r.amount_minor),
      cardLast4: r.card_last4 === null ? null : String(r.card_last4),
    })),
    [
      { kind: "card", amountMinor: unit - cash, cardLast4: "4242" },
      { kind: "cash", amountMinor: cash, cardLast4: null },
    ],
  );
});

test("staff collect by sadad_app stores payment_method without order_tenders rows and detailOrder reconstructs it", async () => {
  const placed = await place("SADADPOS1");
  const response = await collect(placed.id, [
    { kind: "sadad_app", amountMinor: unit },
  ]);
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  const row = await orderRow(placed.id);
  assert.equal(String(row.payment_method), "sadad_app");
  assert.ok(row.paid_at);
  const tenders = (
    await db.execute({
      sql: "SELECT kind, amount_minor FROM order_tenders WHERE order_id=?",
      args: [placed.id],
    })
  ).rows;
  assert.equal(tenders.length, 0);
  const { detailOrder } = await import("../src/ordering/orders");
  const detail = await detailOrder({ kind: "all" }, placed.id);
  assert.equal(detail.paymentMethod, "sadad_app");
  assert.deepEqual(detail.tenders, [{ kind: "sadad_app", amountMinor: unit }]);
});
