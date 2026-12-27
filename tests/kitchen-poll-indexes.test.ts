import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient, type InValue } from "@libsql/client";
import { orderQuery } from "../src/ordering/contracts";
import { branchClause } from "../src/ordering/scope";
import { activeStatuses, printableStatuses } from "../src/ordering/status";
import { CMS_KITCHEN, NOT_VOIDED } from "../src/ordering/visibility";
import { prepareTestDb } from "./helpers/test-db";

type Captured = { sql: string; args: InValue[] };
type Fix = {
  n: number;
  branch: "down-town" | "al-khor";
  status: string;
  method: string;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
  surface: "pickup" | "staff";
  printCount: number;
  voidedAt: string | null;
  amendedAt: string | null;
  arrivedAt: string | null;
  orderNumber: number;
};

const SORT = "COALESCE(paid_at, created_at)";
const active = new Set<string>(activeStatuses);
const printable = new Set<string>(printableStatuses);
const town = { kind: "branch" as const, branchId: "down-town" as const };
const all = { kind: "all" as const };
const iso = (minute: number) =>
  new Date(Date.UTC(2026, 10, 5, 10, 0, 0) + minute * 60_000).toISOString();
const id = (n: number) =>
  `SU-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const cursorId = id(10);

const captured: Captured[] = [];
let dir = "";
let db: (typeof import("../src/cms/db"))["db"];
let listOrders: (typeof import("../src/ordering/orders"))["listOrders"];
let kitchenActivitySignal: (typeof import("../src/ordering/kitchen-watch"))["kitchenActivitySignal"];
let originalExecute: (
  this: unknown,
  stmt: unknown,
  args?: unknown,
) => Promise<unknown>;
let originalBatch: (
  this: unknown,
  stmts: unknown,
  mode?: unknown,
) => Promise<unknown>;
let proto: { execute: typeof originalExecute; batch: typeof originalBatch };

function argsOf(value: unknown): InValue[] {
  return Array.isArray(value) ? (value as InValue[]) : [];
}

function record(stmt: unknown) {
  if (typeof stmt === "string") captured.push({ sql: stmt, args: [] });
  else if (stmt && typeof stmt === "object" && "sql" in stmt) {
    const sql = String((stmt as { sql: unknown }).sql);
    captured.push({ sql, args: argsOf((stmt as { args?: unknown }).args) });
  }
}

function installCapture() {
  const probe = createClient({ url: `file:${join(dir, "probe.db")}` });
  proto = Object.getPrototypeOf(probe) as typeof proto;
  probe.close();
  originalExecute = proto.execute;
  originalBatch = proto.batch;
  proto.execute = function (this: unknown, stmt: unknown, args?: unknown) {
    record(typeof stmt === "string" ? { sql: stmt, args } : stmt);
    return originalExecute.call(this, stmt, args);
  };
  proto.batch = function (this: unknown, stmts: unknown, mode?: unknown) {
    if (Array.isArray(stmts)) for (const stmt of stmts) record(stmt);
    return originalBatch.call(this, stmts, mode);
  };
}

function restoreCapture() {
  if (!proto) return;
  proto.execute = originalExecute;
  proto.batch = originalBatch;
}

function only(pred: (sql: string) => boolean) {
  const hits = captured.filter((stmt) => pred(stmt.sql));
  assert.equal(hits.length, 1, hits.map((stmt) => stmt.sql).join("\n---\n"));
  return hits[0]!;
}

function kitchen(row: Fix) {
  const pickup =
    row.surface === "pickup" &&
    (row.method === "pay_at_pickup" || row.paidAt !== null);
  return (pickup || row.surface === "staff") && row.voidedAt === null;
}

function sortAt(row: Fix) {
  return row.paidAt ?? row.createdAt;
}

function maxText(values: (string | null)[]) {
  let max: string | null = null;
  for (const value of values) {
    if (value === null) continue;
    if (max === null || value > max) max = value;
  }
  return max ?? "";
}

function cmpDesc(left: string, right: string) {
  if (left === right) return 0;
  return left < right ? 1 : -1;
}

const rows: Fix[] = [
  {
    n: 1,
    branch: "down-town",
    status: "preparing",
    method: "pay_at_pickup",
    paidAt: null,
    createdAt: iso(-40),
    updatedAt: iso(90),
    surface: "pickup",
    printCount: 0,
    voidedAt: null,
    amendedAt: null,
    arrivedAt: null,
    orderNumber: 101,
  },
  {
    n: 8,
    branch: "down-town",
    status: "ready",
    method: "mock",
    paidAt: iso(-10),
    createdAt: iso(-10),
    updatedAt: iso(-10),
    surface: "pickup",
    printCount: 0,
    voidedAt: null,
    amendedAt: null,
    arrivedAt: null,
    orderNumber: 108,
  },
  {
    n: 9,
    branch: "down-town",
    status: "ready",
    method: "mock",
    paidAt: iso(0),
    createdAt: iso(-5),
    updatedAt: iso(0),
    surface: "pickup",
    printCount: 1,
    voidedAt: null,
    amendedAt: null,
    arrivedAt: null,
    orderNumber: 109,
  },
  {
    n: 10,
    branch: "down-town",
    status: "accepted",
    method: "mock",
    paidAt: iso(0),
    createdAt: iso(-4),
    updatedAt: iso(0),
    surface: "pickup",
    printCount: 0,
    voidedAt: null,
    amendedAt: iso(15),
    arrivedAt: iso(12),
    orderNumber: 110,
  },
  {
    n: 11,
    branch: "down-town",
    status: "placed",
    method: "pay_at_pickup",
    paidAt: iso(0),
    createdAt: iso(-3),
    updatedAt: iso(0),
    surface: "pickup",
    printCount: 0,
    voidedAt: null,
    amendedAt: null,
    arrivedAt: null,
    orderNumber: 200,
  },
  {
    n: 12,
    branch: "down-town",
    status: "paid",
    method: "mock",
    paidAt: iso(0),
    createdAt: iso(-2),
    updatedAt: iso(0),
    surface: "pickup",
    printCount: 0,
    voidedAt: null,
    amendedAt: null,
    arrivedAt: null,
    orderNumber: 100,
  },
  {
    n: 14,
    branch: "al-khor",
    status: "ready",
    method: "mock",
    paidAt: iso(0),
    createdAt: iso(-1),
    updatedAt: iso(0),
    surface: "pickup",
    printCount: 0,
    voidedAt: null,
    amendedAt: null,
    arrivedAt: null,
    orderNumber: 114,
  },
  {
    n: 20,
    branch: "down-town",
    status: "preparing",
    method: "mock",
    paidAt: iso(20),
    createdAt: iso(20),
    updatedAt: iso(20),
    surface: "pickup",
    printCount: 0,
    voidedAt: null,
    amendedAt: null,
    arrivedAt: null,
    orderNumber: 120,
  },
  {
    n: 21,
    branch: "down-town",
    status: "completed",
    method: "mock",
    paidAt: iso(30),
    createdAt: iso(30),
    updatedAt: iso(30),
    surface: "pickup",
    printCount: 0,
    voidedAt: null,
    amendedAt: null,
    arrivedAt: null,
    orderNumber: 121,
  },
  {
    n: 22,
    branch: "down-town",
    status: "cancelled",
    method: "mock",
    paidAt: iso(40),
    createdAt: iso(40),
    updatedAt: iso(40),
    surface: "pickup",
    printCount: 0,
    voidedAt: null,
    amendedAt: iso(180),
    arrivedAt: null,
    orderNumber: 122,
  },
  {
    n: 23,
    branch: "al-khor",
    status: "ready",
    method: "mock",
    paidAt: iso(50),
    createdAt: iso(50),
    updatedAt: iso(50),
    surface: "pickup",
    printCount: 0,
    voidedAt: null,
    amendedAt: null,
    arrivedAt: null,
    orderNumber: 123,
  },
  {
    n: 24,
    branch: "down-town",
    status: "ready",
    method: "mock",
    paidAt: iso(60),
    createdAt: iso(60),
    updatedAt: iso(200),
    surface: "pickup",
    printCount: 0,
    voidedAt: iso(61),
    amendedAt: iso(200),
    arrivedAt: iso(200),
    orderNumber: 124,
  },
  {
    n: 25,
    branch: "down-town",
    status: "placed",
    method: "mock",
    paidAt: null,
    createdAt: iso(70),
    updatedAt: iso(70),
    surface: "pickup",
    printCount: 0,
    voidedAt: null,
    amendedAt: null,
    arrivedAt: null,
    orderNumber: 125,
  },
  {
    n: 26,
    branch: "down-town",
    status: "placed",
    method: "pay_at_pickup",
    paidAt: null,
    createdAt: iso(80),
    updatedAt: iso(80),
    surface: "pickup",
    printCount: 0,
    voidedAt: null,
    amendedAt: null,
    arrivedAt: null,
    orderNumber: 126,
  },
  {
    n: 27,
    branch: "down-town",
    status: "preparing",
    method: "cash",
    paidAt: null,
    createdAt: iso(85),
    updatedAt: iso(85),
    surface: "staff",
    printCount: 1,
    voidedAt: null,
    amendedAt: null,
    arrivedAt: null,
    orderNumber: 127,
  },
];

function oracle() {
  const signalRows = rows.filter(
    (row) => kitchen(row) && active.has(row.status),
  );
  const cursorSort = sortAt(rows.find((row) => row.n === 10)!);
  const cursorRows = rows.filter(
    (row) =>
      kitchen(row) &&
      row.branch === "down-town" &&
      (sortAt(row) > cursorSort ||
        (sortAt(row) === cursorSort && id(row.n) > cursorId)),
  );
  cursorRows.sort(
    (left, right) =>
      cmpDesc(sortAt(left), sortAt(right)) ||
      right.orderNumber - left.orderNumber ||
      cmpDesc(id(left.n), id(right.n)),
  );
  return {
    signal: [
      String(signalRows.length),
      maxText(signalRows.map((row) => row.updatedAt)),
      maxText(signalRows.map((row) => row.amendedAt)),
      maxText(signalRows.map((row) => row.arrivedAt)),
      maxText(signalRows.map((row) => sortAt(row))),
    ].join("|"),
    unprinted: rows.filter(
      (row) =>
        kitchen(row) && row.printCount === 0 && printable.has(row.status),
    ).length,
    ids: cursorRows.map((row) => id(row.n)),
  };
}

async function planLines(stmt: Captured) {
  const result = await db.execute({
    sql: `EXPLAIN QUERY PLAN ${stmt.sql}`,
    args: stmt.args,
  });
  return result.rows.map((row) => String(row.detail));
}

function assertSearch(
  details: string[],
  index: string,
  expressionRange = false,
) {
  const line = details.find((detail) => detail.includes(index));
  assert.ok(line, details.join("\n"));
  assert.match(line, new RegExp(`^SEARCH orders USING INDEX ${index}\\b`));
  assert.equal(
    details.some((detail) => /\bSCAN\b/.test(detail)),
    false,
  );
  if (expressionRange) assert.match(line, /<expr>(?:>|>=)/);
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sn-kitchen-poll-"));
  process.env.CMS_DATABASE_URL = `file:${join(dir, "test.db")}`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "";
  installCapture();
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  ({ db } = await import("../src/cms/db"));
  ({ listOrders } = await import("../src/ordering/orders"));
  ({ kitchenActivitySignal } = await import("../src/ordering/kitchen-watch"));
  for (const row of rows) {
    await db.execute({
      sql: `INSERT INTO orders (
        id, branch_id, status, payment_method, paid_at,
        session_hash, idempotency_key, request_hash, snapshot, total_minor, currency,
        created_at, updated_at, order_number, print_count, order_surface,
        voided_at, amended_at, customer_arrived_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      args: [
        id(row.n),
        row.branch,
        row.status,
        row.method,
        row.paidAt,
        "session",
        String(row.n),
        "request",
        "{}",
        1000,
        "QAR",
        row.createdAt,
        row.updatedAt,
        row.orderNumber,
        row.printCount,
        row.surface,
        row.voidedAt,
        row.amendedAt,
        row.arrivedAt,
      ],
    });
  }
});

after(() => {
  restoreCapture();
  db?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("kitchen poll seeks the partial indexes and keeps the same signal, counts, and rows", async () => {
  const before = oracle();
  const branch = branchClause(town);
  const cursorSort = String(
    (
      await db.execute({
        sql: `SELECT ${SORT} AS sort_at FROM orders WHERE id=?`,
        args: [cursorId],
      })
    ).rows[0]?.sort_at,
  );
  const oldWhere = `${CMS_KITCHEN} AND ${branch.sql} AND ${NOT_VOIDED} AND (${SORT}>? OR (${SORT}=? AND id>?))`;
  const oldArgs = [...branch.args, cursorSort, cursorSort, cursorId];
  const oldIds = (
    await db.execute({
      sql: `SELECT id FROM orders WHERE ${oldWhere} ORDER BY ${SORT} DESC, order_number DESC, id DESC`,
      args: oldArgs,
    })
  ).rows.map((row) => String(row.id));
  const oldCount = Number(
    (
      await db.execute({
        sql: `SELECT COUNT(*) AS n FROM orders WHERE ${oldWhere}`,
        args: oldArgs,
      })
    ).rows[0]?.n,
  );
  assert.deepEqual(oldIds, before.ids);
  assert.equal(oldCount, before.ids.length);

  captured.length = 0;
  const signal = await kitchenActivitySignal(all);
  const signalStmt = only(
    (sql) =>
      sql.includes("MAX(updated_at)") && sql.includes("branch_id IS NOT NULL"),
  );

  captured.length = 0;
  const allList = await listOrders(all, orderQuery.parse({ limit: 1 }));
  const unprintedStmt = only(
    (sql) =>
      sql.includes("SELECT COUNT(*)") &&
      sql.includes("print_count=0") &&
      sql.includes("branch_id IS NOT NULL") &&
      !sql.includes("print_claimed_at"),
  );

  captured.length = 0;
  const listed = await listOrders(
    town,
    orderQuery.parse({ since: cursorId, limit: 100 }),
  );
  const listStmt = only(
    (sql) =>
      sql.includes("ORDER BY") &&
      sql.includes("LIMIT") &&
      sql.includes(`${SORT}>=?`),
  );
  const countStmt = only(
    (sql) =>
      sql.startsWith("SELECT COUNT(*)") &&
      sql.includes("id>?") &&
      sql.includes(`${SORT}>=?`),
  );

  assert.deepEqual(
    {
      signal,
      unprinted: allList.unprintedCount,
      count: listed.newCount,
      ids: listed.rows.map((row) => row.id),
    },
    {
      signal: before.signal,
      unprinted: before.unprinted,
      count: oldCount,
      ids: oldIds,
    },
  );

  assertSearch(await planLines(signalStmt), "orders_kitchen_status");
  assertSearch(await planLines(unprintedStmt), "orders_kitchen_status");
  assertSearch(await planLines(listStmt), "orders_kitchen_sort", true);
  assertSearch(await planLines(countStmt), "orders_kitchen_sort", true);
});

test("all-branches changed poll seeks the cursor and arrival indexes and keeps the same counts and rows", async () => {
  const cursor = rows.find((row) => row.n === 10)!;
  const since = iso(0);
  const after = rows.filter(
    (row) =>
      kitchen(row) &&
      (sortAt(row) > sortAt(cursor) ||
        (sortAt(row) === sortAt(cursor) && id(row.n) > cursorId)),
  );
  after.sort(
    (left, right) =>
      cmpDesc(sortAt(left), sortAt(right)) ||
      right.orderNumber - left.orderNumber ||
      cmpDesc(id(left.n), id(right.n)),
  );
  const arrived = rows.filter(
    (row) => kitchen(row) && row.arrivedAt !== null && row.arrivedAt > since,
  ).length;
  assert.ok(arrived > 0);

  captured.length = 0;
  const listed = await listOrders(
    all,
    orderQuery.parse({ since: cursorId, limit: 100, arrivedSince: since }),
  );
  const listStmt = only(
    (sql) =>
      sql.includes("ORDER BY") &&
      sql.includes("LIMIT") &&
      sql.includes(`${SORT}>=?`),
  );
  const countStmt = only(
    (sql) =>
      sql.startsWith("SELECT COUNT(*)") &&
      sql.includes("id>?") &&
      sql.includes(`${SORT}>=?`),
  );
  const arrivedStmt = only((sql) => sql.includes("customer_arrived_at>?"));

  assert.deepEqual(
    {
      ids: listed.rows.map((row) => row.id),
      count: listed.newCount,
      arrived: listed.arrivedCount,
    },
    { ids: after.map((row) => id(row.n)), count: after.length, arrived },
  );
  assertSearch(await planLines(listStmt), "orders_kitchen_sort_all", true);
  assertSearch(await planLines(countStmt), "orders_kitchen_sort_all", true);
  assertSearch(await planLines(arrivedStmt), "orders_kitchen_arrived");
});
