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
import { createClient } from "@libsql/client";
import { prepareTestDb } from "./helpers/test-db";

const nodeRequire = createRequire(import.meta.url);
const ADMIN_TOKEN = "kitchen-watch-admin";

let db: (typeof import("../src/cms/db"))["db"];
let createRoute: typeof import("../src/app/api/admin/orders/route");
let kitchenWatch: typeof import("../src/ordering/kitchen-watch");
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
)!;
const selection = defaultSelection(dish);
const unit = Math.round(unitPrice(dish, selection) * 100);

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
  dir = mkdtempSync(join(tmpdir(), "sn-kitchen-watch-"));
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
  await db.execute({
    sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
      VALUES (?,?,?,?,?,1,NULL,?,?)`,
    args: ["US-kw-admin", "kw-admin", "x", "admin", null, now, now],
  });
  await db.execute({
    sql: `INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,?,?,?)`,
    args: [
      createHash("sha256").update(ADMIN_TOKEN).digest("hex"),
      "US-kw-admin",
      1,
      Date.now() + 3_600_000,
      now,
    ],
  });
  createRoute = await import("../src/app/api/admin/orders/route");
  kitchenWatch = await import("../src/ordering/kitchen-watch");
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test("kitchen activity signal changes when a staff order is punched", async () => {
  assert.ok(
    kitchenWatch.KITCHEN_WATCH_MS >= 2_000 &&
      kitchenWatch.KITCHEN_WATCH_MS <= 3_000,
  );
  const before = await kitchenWatch.kitchenActivitySignal({
    kind: "branch",
    branchId: "down-town",
  });
  const version = await kitchenWatch.orderActivityVersion({
    kind: "branch",
    branchId: "down-town",
  });
  installStaffCookie(ADMIN_TOKEN);
  const response = await createRoute.POST(
    post("http://localhost/api/admin/orders", {
      branchId: "down-town",
      plate: "WATCH1",
      instructions: "",
      idempotencyKey: randomUUID().replace(/-/g, ""),
      lines: [
        {
          dishId: dish.id,
          selection,
          quantity: 1,
          note: "",
          expectedUnitMinor: unit,
        },
      ],
    }),
  );
  assert.equal(
    response.status,
    201,
    JSON.stringify(await response.clone().json()),
  );
  const after = await kitchenWatch.kitchenActivitySignal({
    kind: "branch",
    branchId: "down-town",
  });
  assert.notEqual(after, before);
  assert.notEqual(
    await kitchenWatch.orderActivityVersion({
      kind: "branch",
      branchId: "down-town",
    }),
    version,
  );
});

async function punch(plate: string) {
  installStaffCookie(ADMIN_TOKEN);
  const response = await createRoute.POST(
    post("http://localhost/api/admin/orders", {
      branchId: "down-town",
      plate,
      instructions: "",
      idempotencyKey: randomUUID().replace(/-/g, ""),
      lines: [
        {
          dishId: dish.id,
          selection,
          quantity: 1,
          note: "",
          expectedUnitMinor: unit,
        },
      ],
    }),
  );
  assert.equal(
    response.status,
    201,
    JSON.stringify(await response.clone().json()),
  );
  return ((await response.json()) as { id: string }).id;
}

const ctx = { actor: "kw-admin", ip: "127.0.0.1", userAgent: "test" };
const downtown = { kind: "branch", branchId: "down-town" } as const;

test("kitchen activity signal changes when another device changes an order status", async () => {
  const { transitionOrder } = await import("../src/ordering/orders");
  const id = await punch("WATCH2");
  const before = await kitchenWatch.kitchenActivitySignal(downtown);
  const version = await kitchenWatch.orderActivityVersion(downtown);
  await transitionOrder(
    { kind: "all" },
    id,
    { expected: "preparing", to: "ready" },
    ctx,
    new Date(Date.now() + 5_000),
    "admin",
  );
  assert.notEqual(await kitchenWatch.kitchenActivitySignal(downtown), before);
  assert.notEqual(await kitchenWatch.orderActivityVersion(downtown), version);
});

test("kitchen activity signal changes when another device voids an order", async () => {
  const { voidOrder } = await import("../src/ordering/order-void");
  const id = await punch("WATCH3");
  const before = await kitchenWatch.kitchenActivitySignal(downtown);
  const version = await kitchenWatch.orderActivityVersion(downtown);
  await voidOrder({ kind: "all" }, id, { reason: "test_order" }, ctx, "admin");
  assert.notEqual(await kitchenWatch.kitchenActivitySignal(downtown), before);
  assert.notEqual(await kitchenWatch.orderActivityVersion(downtown), version);
});

const khor = { kind: "branch", branchId: "al-khor" } as const;
const all = { kind: "all" } as const;
const versions = () =>
  Promise.all(
    [downtown, khor, all].map((scope) =>
      kitchenWatch.orderActivityVersion(scope),
    ),
  );
const sqlOf = (stmt: unknown) =>
  typeof stmt === "string"
    ? stmt
    : String((stmt as { sql?: unknown })?.sql ?? "");

/** Records every statement the libSQL client runs until restore(). */
function captureSql() {
  const probe = createClient({ url: `file:${join(dir, "probe.db")}` });
  const proto = Object.getPrototypeOf(probe) as {
    execute: (...args: unknown[]) => Promise<unknown>;
    batch: (...args: unknown[]) => Promise<unknown>;
  };
  probe.close();
  const { execute, batch } = proto;
  const sql: string[] = [];
  let batches = 0;
  proto.execute = function (this: unknown, ...args: unknown[]) {
    sql.push(sqlOf(args[0]));
    return execute.apply(this, args);
  };
  proto.batch = function (this: unknown, ...args: unknown[]) {
    batches += 1;
    if (Array.isArray(args[0]))
      for (const stmt of args[0]) sql.push(sqlOf(stmt));
    return batch.apply(this, args);
  };
  return {
    sql,
    batches: () => batches,
    restore() {
      proto.execute = execute;
      proto.batch = batch;
    },
  };
}

test("order activity triggers bump the branch row and the all-branches row on every orders write", async () => {
  const id = await punch("WATCH4");
  let before = await versions();
  // Trigger writes do not count as changes, so changes()=1 guards in write batches still hold.
  const [update, changes] = await db.batch(
    [
      {
        sql: "UPDATE orders SET customer_arrived_at=? WHERE id=?",
        args: [new Date().toISOString(), id],
      },
      "SELECT changes() AS n",
    ],
    "write",
  );
  assert.equal(update.rowsAffected, 1);
  assert.equal(Number(changes.rows[0].n), 1);
  let after = await versions();
  assert.notEqual(after[0], before[0]);
  assert.equal(after[1], before[1]);
  assert.notEqual(after[2], before[2]);

  before = after;
  await db.execute({
    sql: "UPDATE orders SET branch_id='al-khor' WHERE id=?",
    args: [id],
  });
  after = await versions();
  assert.notEqual(after[0], before[0]);
  assert.notEqual(after[1], before[1]);
  assert.notEqual(after[2], before[2]);

  // A bare row with no edits or tenders, so it can be deleted.
  const bare = "SU-00000000-0000-4000-8000-00000000kw01";
  const now = new Date().toISOString();
  before = after;
  await db.execute({
    sql: `INSERT INTO orders (id,branch_id,session_hash,idempotency_key,request_hash,snapshot,total_minor,created_at,updated_at)
      VALUES (?,'al-khor','kw','kw-bare','kw','{}',0,?,?)`,
    args: [bare, now, now],
  });
  after = await versions();
  assert.equal(after[0], before[0]);
  assert.notEqual(after[1], before[1]);
  assert.notEqual(after[2], before[2]);

  before = after;
  await db.execute({ sql: "DELETE FROM orders WHERE id=?", args: [bare] });
  after = await versions();
  assert.equal(after[0], before[0]);
  assert.notEqual(after[1], before[1]);
  assert.notEqual(after[2], before[2]);

  const plan = await db.execute({
    sql: "EXPLAIN QUERY PLAN SELECT version FROM order_activity WHERE scope=?",
    args: ["down-town"],
  });
  assert.deepEqual(
    plan.rows.map((row) => String(row.detail)),
    ["SEARCH order_activity USING PRIMARY KEY (scope=?)"],
  );
});

test("an order poll with the current version reads one row and skips the board queries", async () => {
  installStaffCookie(ADMIN_TOKEN);
  const first = await createRoute.GET(
    new Request("http://localhost/api/admin/orders?limit=1"),
  );
  const body = (await first.json()) as { version: string; rows: unknown[] };
  assert.equal(first.status, 200);
  assert.ok(Array.isArray(body.rows));
  assert.match(body.version, /^\*:\d+$/);
  const url = `http://localhost/api/admin/orders?limit=1&version=${encodeURIComponent(body.version)}`;
  const capture = captureSql();
  try {
    const same = await createRoute.GET(new Request(url));
    assert.deepEqual(await same.json(), {
      unchanged: true,
      version: body.version,
    });
    assert.equal(
      capture.sql.filter((text) => /\bFROM orders\b/i.test(text)).length,
      0,
      capture.sql.join("\n"),
    );
    assert.equal(
      capture.sql.filter((text) => text.includes("FROM order_activity")).length,
      1,
    );
    assert.equal(capture.batches(), 0);
  } finally {
    capture.restore();
  }
  await punch("WATCH5");
  const changed = await createRoute.GET(new Request(url));
  const next = (await changed.json()) as {
    version: string;
    rows: unknown[];
    unchanged?: true;
  };
  assert.equal(next.unchanged, undefined);
  assert.ok(next.rows.length > 0);
  assert.notEqual(next.version, body.version);
});

test("the SSE watch reads only the version row while nothing changes, then wakes on a write", async () => {
  const eventsRoute = await import("../src/app/api/admin/orders/events/route");
  installStaffCookie(ADMIN_TOKEN);
  const abort = new AbortController();
  const response = await eventsRoute.GET(
    new Request("http://localhost/api/admin/orders/events", {
      signal: abort.signal,
    }),
  );
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const nextEvent = async () => decoder.decode((await reader.read()).value);
  try {
    assert.match(await nextEvent(), /^event: ready/);
    const capture = captureSql();
    try {
      await new Promise((resolve) =>
        setTimeout(resolve, kitchenWatch.KITCHEN_WATCH_MS + 500),
      );
      assert.ok(capture.sql.length >= 1);
      assert.ok(
        capture.sql.every((text) => text.includes("FROM order_activity")),
        capture.sql.join("\n"),
      );
    } finally {
      capture.restore();
    }
    await punch("WATCH6");
    assert.match(await nextEvent(), /^event: kitchen/);
  } finally {
    abort.abort();
    await reader.cancel().catch(() => {});
  }
});
