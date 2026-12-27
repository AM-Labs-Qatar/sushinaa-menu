import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import {
  attemptFromPredicate,
  attemptStatuses,
  canAttemptTransition,
  sealedAttemptStatuses,
  type AttemptStatus,
} from "../src/ordering/payment-attempt";
import {
  canTransition,
  statuses,
  terminalStatuses,
  type OrderStatus,
} from "../src/ordering/status";

// Property tests: random event sequences (duplicates, reordering, late events)
// against the real transition tables and the SQL guard built from them.
// Seeded so a failure names the seed that reproduces it.
const RUNS = 400;

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(rand: () => number, list: readonly T[]) =>
  list[Math.floor(rand() * list.length)];

test("order status: random walks never revisit a status, never leave refunded, and refund only a paid order", () => {
  for (let seed = 1; seed <= RUNS; seed += 1) {
    const rand = rng(seed);
    const paidAt = rand() < 0.5 ? "2026-12-15T08:00:00.000Z" : null;
    let status: OrderStatus = rand() < 0.5 ? "placed" : "paid";
    const seen = new Set<OrderStatus>([status]);
    for (let step = 0; step < 30; step += 1) {
      const to = pick(rand, statuses);
      if (!canTransition(status, to, paidAt)) continue;
      assert.ok(
        !seen.has(to),
        `seed ${seed}: ${status} -> ${to} revisits a status`,
      );
      assert.ok(
        to !== "placed" && to !== "paid",
        `seed ${seed}: moved back to ${to}`,
      );
      if (to === "refunded")
        assert.ok(paidAt, `seed ${seed}: refunded an unpaid order`);
      status = to;
      seen.add(to);
    }
    if (status === "refunded") {
      for (const to of statuses)
        assert.equal(
          canTransition(status, to, paidAt),
          false,
          `seed ${seed}: ${status} -> ${to}`,
        );
    }
    if (status === "completed") {
      for (const to of statuses) {
        if (to === "refunded")
          assert.equal(
            canTransition(status, to, paidAt),
            Boolean(paidAt),
            `seed ${seed}: completed -> refunded`,
          );
        else
          assert.equal(
            canTransition(status, to, paidAt),
            false,
            `seed ${seed}: ${status} -> ${to}`,
          );
      }
    }
    assert.ok(seen.size <= statuses.length);
  }
  assert.deepEqual([...terminalStatuses].sort(), [
    "cancelled",
    "completed",
    "refunded",
  ]);
});

test("payment attempt: duplicate and out-of-order callbacks through the SQL guard pay at most once and match the graph", async () => {
  const db = createClient({ url: ":memory:" });
  await db.execute(
    "CREATE TABLE payment_attempts (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
  );
  const events: readonly AttemptStatus[] = attemptStatuses;
  for (let seed = 1; seed <= RUNS; seed += 1) {
    const rand = rng(seed);
    await db.execute({
      sql: "INSERT OR REPLACE INTO payment_attempts (id, status) VALUES (1, ?)",
      args: ["awaiting_payment"],
    });
    let model: AttemptStatus = "awaiting_payment";
    let paidWrites = 0;
    let sealedAt: AttemptStatus | null = null;
    const length = 1 + Math.floor(rand() * 12);
    let last: AttemptStatus = "awaiting_payment";
    for (let step = 0; step < length; step += 1) {
      // Callbacks repeat: half the time replay the previous event.
      const to: AttemptStatus =
        step > 0 && rand() < 0.5 ? last : pick(rand, events);
      last = to;
      const result: { rowsAffected: number } = await db.execute({
        sql: `UPDATE payment_attempts SET status = ? WHERE id = 1 AND ${attemptFromPredicate(to)}`,
        args: [to],
      });
      const allowed = canAttemptTransition(model, to);
      assert.equal(
        result.rowsAffected,
        allowed ? 1 : 0,
        `seed ${seed}: ${model} -> ${to}`,
      );
      if (sealedAt)
        assert.equal(
          result.rowsAffected,
          0,
          `seed ${seed}: write after sealed ${sealedAt}`,
        );
      if (allowed) model = to;
      if (allowed && to === "paid") paidWrites += 1;
      if (
        (sealedAttemptStatuses as readonly string[]).includes(model) &&
        model !== "failed"
      )
        sealedAt = model;
    }
    const row = await db.execute(
      "SELECT status FROM payment_attempts WHERE id = 1",
    );
    assert.equal(
      row.rows[0].status,
      model,
      `seed ${seed}: DB and graph disagree`,
    );
    assert.ok(paidWrites <= 1, `seed ${seed}: paid ${paidWrites} times`);
    if (model === "paid") assert.equal(paidWrites, 1);
  }
  db.close();
});
