/* eslint-disable @typescript-eslint/no-require-imports -- node --require preload; this file is CommonJS */
// Playwright's local server only. No application code or deployed environment uses this clock.
// Keep real elapsed time so ordering, rate windows and polling remain realistic.
// Next's cache stores Date.now() and compares it with performance.now(), so both move together.
const NativeDate = Date;
const offset = NativeDate.parse('2026-10-23T15:00:00+03:00') - NativeDate.now();
global.Date = class extends NativeDate {
  constructor(...args) { if (args.length) super(...args); else super(NativeDate.now() + offset); }
  static parse(value) { return NativeDate.parse(value); }
  static UTC(...args) { return NativeDate.UTC(...args); }
  static now() { return NativeDate.now() + offset; }
};
const nativeNow = performance.now.bind(performance);
performance.now = () => nativeNow() + offset;

// Every run anchors Date.now() at the same instant. Wipe transactional rows so
// a previous suite's orders (with later anchored timestamps) cannot bury new
// tickets past the live queue's page size, and sign-in counters stay fresh.
const databaseUrl = process.env.CMS_DATABASE_URL || "";
if (databaseUrl.startsWith("file:")) {
  try {
    const { DatabaseSync } = require("node:sqlite");
    const path = require("node:path");
    const file = path.resolve(databaseUrl.slice("file:".length).replace(/^\/\//, ""));
    const db = new DatabaseSync(file);
    // Child rows and append-only triggers otherwise abort the batch before orders.
    db.exec("PRAGMA foreign_keys = OFF");
    const triggers = db.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql LIKE '%DELETE%'",
    ).all();
    for (const trigger of triggers) db.exec(`DROP TRIGGER IF EXISTS "${trigger.name}"`);
    for (const table of [
      "login_attempts",
      "order_tenders",
      "order_adjustments",
      "order_edits",
      "order_events",
      "order_outbox",
      "payment_events",
      "payment_attempts",
      "coupon_redemptions",
    ]) {
      try { db.exec(`DELETE FROM ${table}`); } catch { /* Table is created on first use. */ }
    }
    try { db.exec("DELETE FROM audit WHERE entity_type = 'order'"); } catch { /* Audit may be append-only. */ }
    try { db.exec("DELETE FROM orders"); } catch { /* No orders table yet. */ }
    for (const trigger of triggers) if (trigger.sql) db.exec(trigger.sql);
    db.exec("PRAGMA foreign_keys = ON");
    db.close();
  } catch { /* Tables appear on first use / migration. */ }
}
