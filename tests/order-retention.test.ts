import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareTestDb } from "./helpers/test-db";
import { randomUUID } from "node:crypto";
import { menuSchema } from "../src/cms/schema";
import { checkoutSchema } from "../src/ordering/checkout/validation";
import { quoteOrder, type OrderSnapshot } from "../src/ordering/checkout/quote";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import {
  DEFAULT_ORDER_RETENTION_DAYS,
  inferClosedAt,
  orderRetentionDays,
  retentionCutoffIso,
} from "../src/ordering/retention";

let repository: typeof import("../src/ordering/checkout/repository");
let orders: typeof import("../src/ordering/orders");
let voidOrder: typeof import("../src/ordering/order-void").voidOrder;
let db: (typeof import("../src/cms/db"))["db"];
let dir: string;
const ctx = { actor: "test-staff", ip: null, userAgent: null };
const admin = { kind: "all" as const };
const menu = menuSchema.parse(
  JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
);
const when = new Date("2026-10-23T15:00:00+03:00");
const dish = menu.dishes.find(
  (item) =>
    item.channels.pickup.visible &&
    item.channels.pickup.available &&
    item.kind.type === "simple",
)!;
const quoteInput = checkoutSchema.parse({
  branchId: "down-town",
  customer: {
    name: "Retention guest",
    phone: "97455551234",
    brand: "toyota",
    plate: "Q123456",
    colour: "silver",
    car: "test car",
    instructions: "gate",
  },
  lines: [
    {
      dishId: dish.id,
      selection: defaultSelection(dish),
      quantity: 1,
      note: "line note",
      expectedUnitMinor: Math.round(
        unitPrice(dish, defaultSelection(dish)) * 100,
      ),
    },
  ],
});
let snapshot: OrderSnapshot;

before(async () => {
  snapshot = await quoteOrder(quoteInput, menu, when);
  dir = mkdtempSync(join(tmpdir(), "sn-retention-"));
  process.env.CMS_DATABASE_URL = `file:${dir}/orders.db`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "preview";
  process.env.PAYMENT_PROVIDER = "mock";
  process.env.CRON_SECRET = randomUUID();
  delete process.env.ORDER_RETENTION_DAYS;
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  repository = await import("../src/ordering/checkout/repository");
  orders = await import("../src/ordering/orders");
  ({ voidOrder } = await import("../src/ordering/order-void"));
  ({ db } = await import("../src/cms/db"));
  await repository.initOrders();
});
after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function row(id: string) {
  return (
    await db.execute({ sql: "SELECT * FROM orders WHERE id=?", args: [id] })
  ).rows[0];
}
const place = () =>
  repository.persistPendingOrder(
    randomUUID(),
    randomUUID(),
    randomUUID(),
    snapshot,
    1,
    "pay_at_pickup",
  );
const placeSadad = () =>
  repository.persistPendingOrder(
    randomUUID(),
    randomUUID(),
    randomUUID(),
    snapshot,
    1,
    "sadad",
  );

describe("order retention", { concurrency: false }, () => {
  test("ORDER_RETENTION_DAYS defaults to 90; invalid values throw", () => {
    assert.equal(orderRetentionDays({}), DEFAULT_ORDER_RETENTION_DAYS);
    assert.equal(orderRetentionDays({ ORDER_RETENTION_DAYS: "" }), 90);
    assert.equal(orderRetentionDays({ ORDER_RETENTION_DAYS: "30" }), 30);
    assert.throws(() => orderRetentionDays({ ORDER_RETENTION_DAYS: "0" }));
    assert.throws(() => orderRetentionDays({ ORDER_RETENTION_DAYS: "-1" }));
    assert.throws(() => orderRetentionDays({ ORDER_RETENTION_DAYS: "1.5" }));
    assert.throws(() => orderRetentionDays({ ORDER_RETENTION_DAYS: "3651" }));
    assert.throws(() => orderRetentionDays({ ORDER_RETENTION_DAYS: "nope" }));
  });

  test("eligible at the cutoff exactly; still has PII 1ms inside it", async () => {
    const order = await place();
    const closed = new Date("2026-01-01T12:00:00.000Z");
    await orders.transitionOrder(
      admin,
      order.id,
      { expected: "placed", to: "cancelled", reason: "duplicate" },
      ctx,
      closed,
      "admin",
    );
    assert.equal((await row(order.id)).closed_at, closed.toISOString());
    const cutoff = new Date(closed.getTime() + 90 * 86_400_000);
    await orders.purgeOrders(new Date(cutoff.getTime() - 1));
    assert.equal((await row(order.id)).customer_phone, snapshot.customer.phone);
    await orders.purgeOrders(cutoff);
    assert.equal((await row(order.id)).customer_phone, null);
  });

  test("non-terminal and awaiting-payment never purged, even with an old closed_at", async () => {
    const unpaid = await placeSadad();
    const old = new Date("2020-01-01T00:00:00.000Z").toISOString();
    await db.execute({
      sql: "UPDATE orders SET closed_at=? WHERE id=?",
      args: [old, unpaid.id],
    });
    await orders.purgeOrders(new Date());
    assert.equal(
      (await row(unpaid.id)).customer_phone,
      snapshot.customer.phone,
    );
    assert.equal((await row(unpaid.id)).status, "placed");

    const preparing = await place();
    await orders.transitionOrder(
      admin,
      preparing.id,
      { expected: "placed", to: "accepted" },
      ctx,
      new Date("2026-01-01"),
      "admin",
    );
    await orders.transitionOrder(
      admin,
      preparing.id,
      { expected: "accepted", to: "preparing" },
      ctx,
      new Date("2026-01-01"),
      "admin",
    );
    await db.execute({
      sql: "UPDATE orders SET closed_at=? WHERE id=?",
      args: [old, preparing.id],
    });
    await orders.purgeOrders(new Date());
    assert.equal(
      (await row(preparing.id)).customer_phone,
      snapshot.customer.phone,
    );
  });

  test("voided non-terminal row with old closed_at is purged; items/totals remain", async () => {
    const order = await place();
    await orders.transitionOrder(
      admin,
      order.id,
      { expected: "placed", to: "accepted" },
      ctx,
      new Date("2026-01-01"),
      "admin",
    );
    await orders.transitionOrder(
      admin,
      order.id,
      { expected: "accepted", to: "preparing" },
      ctx,
      new Date("2026-01-01"),
      "admin",
    );
    const closed = new Date("2026-01-01T12:00:00.000Z");
    await voidOrder(
      admin,
      order.id,
      { reason: "test_order", note: "retention" },
      ctx,
      "admin",
    );
    // void stamps closed_at to now; force an old closed_at for eligibility
    await db.execute({
      sql: "UPDATE orders SET closed_at=? WHERE id=?",
      args: [closed.toISOString(), order.id],
    });
    const before = await row(order.id);
    assert.ok(before.voided_at);
    assert.equal(before.status, "preparing");
    await orders.purgeOrders(new Date(closed.getTime() + 91 * 86_400_000));
    const after = await row(order.id);
    assert.equal(after.customer_phone, null);
    assert.equal(after.total_minor, before.total_minor);
    assert.equal(after.status, "preparing");
    assert.ok(after.voided_at);
  });

  test("idempotent rerun: second runScheduledPurge returns 0 and writes no second audit row", async () => {
    const order = await place();
    const closed = new Date("2025-01-01T00:00:00.000Z");
    await orders.transitionOrder(
      admin,
      order.id,
      { expected: "placed", to: "cancelled", reason: "duplicate" },
      ctx,
      closed,
      "admin",
    );
    const now = new Date(closed.getTime() + 100 * 86_400_000);
    const first = await orders.runScheduledPurge(Date.now() + 20_000, now);
    const auditsBefore = Number(
      (
        await db.execute(
          "SELECT COUNT(*) AS n FROM audit WHERE action='orders.purged'",
        )
      ).rows[0].n,
    );
    const second = await orders.runScheduledPurge(Date.now() + 20_000, now);
    assert.ok(first >= 1);
    assert.equal(second, 0);
    assert.equal(
      Number(
        (
          await db.execute(
            "SELECT COUNT(*) AS n FROM audit WHERE action='orders.purged'",
          )
        ).rows[0].n,
      ),
      auditsBefore,
    );
  });

  test("101 eligible rows: all purged across loops, one audit row with count=101", async () => {
    const closed = new Date("2024-06-01T00:00:00.000Z");
    const ids: string[] = [];
    for (let i = 0; i < 101; i += 1) {
      const order = await place();
      await orders.transitionOrder(
        admin,
        order.id,
        { expected: "placed", to: "cancelled", reason: "duplicate" },
        ctx,
        closed,
        "admin",
      );
      ids.push(order.id);
    }
    const beforeAudits = Number(
      (
        await db.execute(
          "SELECT COUNT(*) AS n FROM audit WHERE action='orders.purged'",
        )
      ).rows[0].n,
    );
    const now = new Date(closed.getTime() + 100 * 86_400_000);
    const count = await orders.runScheduledPurge(Date.now() + 60_000, now);
    assert.equal(count, 101);
    for (const id of ids) assert.equal((await row(id)).customer_phone, null);
    const audits = (
      await db.execute({
        sql: "SELECT diff FROM audit WHERE action='orders.purged' ORDER BY id DESC LIMIT 1",
        args: [],
      })
    ).rows;
    assert.equal(
      Number(
        (
          await db.execute(
            "SELECT COUNT(*) AS n FROM audit WHERE action='orders.purged'",
          )
        ).rows[0].n,
      ),
      beforeAudits + 1,
    );
    assert.equal(JSON.parse(String(audits[0].diff)).count, 101);
  });

  test("ORDER_RETENTION_DAYS override changes the cutoff", async () => {
    const order = await place();
    const closed = new Date("2026-03-01T00:00:00.000Z");
    await orders.transitionOrder(
      admin,
      order.id,
      { expected: "placed", to: "cancelled", reason: "duplicate" },
      ctx,
      closed,
      "admin",
    );
    process.env.ORDER_RETENTION_DAYS = "30";
    try {
      await orders.purgeOrders(new Date(closed.getTime() + 20 * 86_400_000));
      assert.equal(
        (await row(order.id)).customer_phone,
        snapshot.customer.phone,
      );
      await orders.purgeOrders(new Date(closed.getTime() + 31 * 86_400_000));
      assert.equal((await row(order.id)).customer_phone, null);
    } finally {
      delete process.env.ORDER_RETENTION_DAYS;
    }
    assert.equal(
      retentionCutoffIso(new Date("2026-04-01T00:00:00.000Z"), 1),
      "2026-03-31T00:00:00.000Z",
    );
  });

  test("legacy row: purge_after set, closed_at null → backfill equals original close time", async () => {
    const closed = new Date("2026-02-10T08:00:00.000Z");
    const purgeAfter = new Date(
      closed.getTime() + 90 * 86_400_000,
    ).toISOString();
    assert.equal(
      inferClosedAt({ purge_after: purgeAfter }),
      closed.toISOString(),
    );
    const order = await place();
    await db.execute({
      sql: `UPDATE orders SET status='cancelled', purge_after=?, closed_at=NULL, updated_at=? WHERE id=?`,
      args: [purgeAfter, closed.toISOString(), order.id],
    });
    const inferred = inferClosedAt({
      purge_after: purgeAfter,
      status: "cancelled",
      updated_at: closed.toISOString(),
    });
    await db.execute({
      sql: "UPDATE orders SET closed_at=? WHERE id=? AND closed_at IS NULL",
      args: [inferred, order.id],
    });
    assert.equal((await row(order.id)).closed_at, closed.toISOString());
    await orders.purgeOrders(new Date(closed.getTime() + 91 * 86_400_000));
    assert.equal((await row(order.id)).customer_phone, null);
  });

  test("cron route 401 with no Authorization, empty, or wrong bearer", async () => {
    const route = await import("../src/app/api/cron/purge-orders/route");
    for (const headers of [
      {},
      { authorization: "" },
      { authorization: "Bearer wrong" },
    ] as HeadersInit[]) {
      const response = await route.GET(
        new Request("http://localhost/api/cron/purge-orders", { headers }),
      );
      assert.equal(response.status, 401);
      assert.equal(await response.text(), "");
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
  });
});
