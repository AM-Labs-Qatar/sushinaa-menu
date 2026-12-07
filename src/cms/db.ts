import { createClient } from "@libsql/client";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { AUDIT_SCHEMA } from "./audit";
import type { DbClient } from "./sql";
export type { DbClient, DbRow, SqlStatement } from "./sql";
import { AMENDED_PRINT_SQL, ARRIVED_SQL, CASHIER_SHIFTS_SQL, CLOSED_AT_SQL, COUPONS_SQL, EDIT_SQL, LAST_RECONCILED_AT_SQL, ORDER_NUMBER_SQL, ORDER_SCHEMA, ORDER_SURFACE_SQL, ORDER_VOID_SQL, OXIPOS_SQL, PAYMENT_ATTENTION_SQL, PAYMENT_EVENTS_SQL, PRINT_SQL, SHIFT_BUSINESS_DATE_SQL, STAFF_POS_SQL, STAFF_SCHEMA, SUPERVISOR_PIN_SQL, TENDER_CARD_LAST4_SQL, TENDER_POSITION_SQL } from "@/ordering/schema";
import { inferClosedAt } from "@/ordering/retention";

import { orderDatabaseAllowed } from "@/ordering/guard";
// Capture configuration once, but create no connection or files during route imports.
export const databaseUrl = process.env.CMS_DATABASE_URL || "file:./data/menu.db";
let client: DbClient | undefined;
/** File DBs: apply writer pragmas before the first query (never race with callers). */
let fileReady: Promise<void> | undefined;
function ensureClient() {
  if (client) return client;
  if (process.env.VERCEL && databaseUrl.startsWith("file:"))
    throw new Error("Set CMS_DATABASE_URL to a remote libSQL database on Vercel.");
  if (databaseUrl.startsWith("file:")) mkdirSync(dirname(databaseUrl.slice(5)), { recursive: true });
  client = createClient({
    url: databaseUrl,
    authToken: process.env.CMS_DATABASE_AUTH_TOKEN,
    // SQLite has one writer. Avoid pooling competing native write transactions locally.
    ...(databaseUrl.startsWith("file:") ? { concurrency: 1 } : {}),
  });
  if (databaseUrl.startsWith("file:")) {
    const open = client;
    fileReady = (async () => {
      await open.execute("PRAGMA busy_timeout = 5000");
      await open.execute("PRAGMA journal_mode = WAL");
    })();
  }
  return client;
}
export const db = new Proxy({} as DbClient, {
  get(_target, key) {
    const active = ensureClient();
    const value = Reflect.get(active, key);
    if (typeof value !== "function") return value;
    if (databaseUrl.startsWith("file:") && ["execute", "batch", "transaction"].includes(String(key))) {
      return async (...args: unknown[]) => {
        if (fileReady) await fileReady;
        for (let attempt = 0; ; attempt++) {
          try { return await value.apply(active, args); }
          catch (error) {
            // Pool exhaustion (TRANSACTION_ACTIVE) or SQLITE_BUSY: wait and retry.
            const code = error instanceof Error && "code" in error ? String(error.code) : "";
            const message = error instanceof Error ? error.message : "";
            const busy = code === "TRANSACTION_ACTIVE" || code === "SQLITE_BUSY" || /database is locked/i.test(message);
            if (attempt >= 100 || !busy) throw error;
            await new Promise(resolve => setTimeout(resolve, 10 + attempt));
          }
        }
      };
    }
    return value.bind(active);
  },
});
const CORE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS menu (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, content TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS media (id TEXT PRIMARY KEY, content BLOB NOT NULL, type TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, failures INTEGER NOT NULL, started INTEGER NOT NULL)`,
  ...AUDIT_SCHEMA,
];

/** Staff and order tables exist only where ordering is allowed. Production keeps the sessions table. */
export function startupStatements(url: string) {
  return [
    ...CORE_SCHEMA,
    ...(orderDatabaseAllowed(url) ? [...STAFF_SCHEMA, ...ORDER_SCHEMA] : []),
  ];
}

let ready: Promise<unknown> | undefined;

/** Apply the ADD COLUMN statements a table is still missing. One owner for the orders and order_tenders alters. */
async function applyMissingColumnAlters(table: string, statements: string[]) {
  const info = await db.execute(`PRAGMA table_info(${table})`);
  const have = new Set(info.rows.map((row) => String(row.name)));
  const alters = statements.filter((sql) => {
    const column = /ADD COLUMN (\w+)/.exec(sql)?.[1];
    return column ? !have.has(column) : false;
  });
  if (alters.length) await db.batch(alters, "write");
}

async function backfillClosedAt() {
  const rows = (await db.execute({
    sql: `SELECT id, purge_after, voided_at, updated_at, status FROM orders WHERE closed_at IS NULL`,
    args: [],
  })).rows;
  for (const row of rows) {
    const closed = inferClosedAt({
      purge_after: row.purge_after,
      voided_at: row.voided_at,
      updated_at: row.updated_at,
      status: row.status,
    });
    if (!closed) continue;
    await db.execute({
      sql: `UPDATE orders SET closed_at=? WHERE id=? AND closed_at IS NULL`,
      args: [closed, String(row.id)],
    });
  }
}

async function ensureOrderColumns() {
  await applyMissingColumnAlters("orders", [...ORDER_NUMBER_SQL, ...PRINT_SQL, ...EDIT_SQL, ...ARRIVED_SQL, ...OXIPOS_SQL, ...ORDER_SURFACE_SQL, ...STAFF_POS_SQL, ...ORDER_VOID_SQL, ...AMENDED_PRINT_SQL, ...CLOSED_AT_SQL, ...PAYMENT_ATTENTION_SQL, ...LAST_RECONCILED_AT_SQL]);
  const creates = [...ORDER_NUMBER_SQL, ...PRINT_SQL, ...EDIT_SQL, ...PAYMENT_EVENTS_SQL, ...ARRIVED_SQL, ...COUPONS_SQL, ...OXIPOS_SQL, ...ORDER_SURFACE_SQL, ...STAFF_POS_SQL, ...SUPERVISOR_PIN_SQL, ...CASHIER_SHIFTS_SQL, ...CLOSED_AT_SQL].filter((sql) => sql.startsWith("CREATE"));

  if (creates.length) await db.batch(creates, "write");
  // Idempotent: closed_at from purge_after−90d, else voided_at, else terminal updated_at.
  await backfillClosedAt();
  // order_tenders gains columns only after its CREATE TABLE has run (see 0013).
  await applyMissingColumnAlters("order_tenders", [...TENDER_CARD_LAST4_SQL, ...TENDER_POSITION_SQL]);
  // cashier_shifts gains business_date + unique index after CREATE TABLE has run (see 0018).
  await applyMissingColumnAlters("cashier_shifts", SHIFT_BUSINESS_DATE_SQL);
  await db.batch(
    SHIFT_BUSINESS_DATE_SQL.filter((sql) => sql.startsWith("CREATE")),
    "write",
  );
  // XXYYABC repeats on the same day next month, so the guest number cannot stay unique forever.
  // Migration 0003 created the index UNIQUE; rebuild it only when it is
  // still unique (or missing), so a correct cold start does no write here.
  const indexes = await db.execute(`PRAGMA index_list(orders)`);
  const branchNumber = indexes.rows.find((row) => String(row.name) === "orders_branch_number");
  if (!branchNumber || Number(branchNumber.unique) === 1) {
    await db.batch([
      "DROP INDEX IF EXISTS orders_branch_number",
      "CREATE INDEX orders_branch_number ON orders(branch_id, order_number)",
    ], "write");
  }
}

export function initDb() {
  return (ready ??= (async () => {
    const { assertDatabaseAllowed } = await import("./env-guard");
    await assertDatabaseAllowed(db);
    await db.batch(startupStatements(databaseUrl), "write");
    // Staff/order schema stays off the live database until ORDERING_LIVE_ENABLED=1.
    if (orderDatabaseAllowed(databaseUrl)) await ensureOrderColumns();
  })().catch((e) => {
    ready = undefined;
    throw e;
  }));
}
