/* eslint-disable @typescript-eslint/no-require-imports -- Node preflight for Playwright; CommonJS. */
// Runs in its own process before `next start`, so node:sqlite never shares a
// handle with @libsql/client in the Next process (CI SQLITE_BUSY).
const databaseUrl = process.env.CMS_DATABASE_URL || "";
if (!databaseUrl.startsWith("file:")) process.exit(0);

const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const file = path.resolve(
  databaseUrl.slice("file:".length).replace(/^\/\//, ""),
);
const db = new DatabaseSync(file);
try {
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("PRAGMA busy_timeout = 5000");
  const triggers = db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql LIKE '%DELETE%'",
    )
    .all();
  for (const trigger of triggers)
    db.exec(`DROP TRIGGER IF EXISTS "${trigger.name}"`);
  for (const table of [
    "shift_cash_movements",
    "cashier_shifts",
    "business_day_closes",
    "login_attempts",
    "order_tenders",
    "order_adjustments",
    "order_edits",
    "order_events",
    "order_outbox",
    "payment_events",
    "payment_attempts",
    "coupon_redemptions",
    "coupons",
  ]) {
    try {
      db.exec(`DELETE FROM ${table}`);
    } catch {
      /* Table is created on first use. */
    }
  }
  try {
    db.exec("DELETE FROM audit WHERE entity_type = 'order'");
  } catch {
    /* Audit may be append-only. */
  }
  try {
    db.exec("DELETE FROM orders");
  } catch {
    /* No orders table yet. */
  }
  for (const trigger of triggers) if (trigger.sql) db.exec(trigger.sql);
  db.exec("PRAGMA foreign_keys = ON");
} finally {
  db.close();
}
