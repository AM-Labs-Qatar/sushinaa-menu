import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { menuSchema } from "../src/cms/schema";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import { withOrderingMode } from "../src/branches/ordering-modes";
import { prepareTestDb } from "./helpers/test-db";
import { settlementReceiptModel } from "../src/ordering/settlement-receipt";
import { SETTLEMENT_COPY_BANNER } from "../src/ordering/print-copies";

let db: (typeof import("../src/cms/db"))["db"];
let initDb: (typeof import("../src/cms/db"))["initDb"];
let createStaffOrder: (typeof import("../src/ordering/staff-create"))["createStaffOrder"];
let transitionOrder: (typeof import("../src/ordering/orders"))["transitionOrder"];
let claimSettlementPrint: (typeof import("../src/ordering/printing"))["claimSettlementPrint"];
let confirmSettlementPrint: (typeof import("../src/ordering/printing"))["confirmSettlementPrint"];
let claimPrint: (typeof import("../src/ordering/printing"))["claimPrint"];
let confirmPrint: (typeof import("../src/ordering/printing"))["confirmPrint"];
let releasePrintClaim: (typeof import("../src/ordering/printing"))["releasePrintClaim"];
let PRINT_CLAIM_MS: number;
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
          hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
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
const ctx = { actor: "admin", ip: "127.0.0.1", userAgent: "test" };
const allScope = { kind: "all" as const };

async function punchAndSettle(
  plate: string,
  at: Date,
  kind: "cash" | "card" | "sadad_app" = "cash",
) {
  const created = await createStaffOrder(
    {
      branchId: "down-town",
      plate,
      phone: "",
      instructions: "",
      couponCode: "",
      idempotencyKey: `settle-${plate}-${at.getTime()}`,
      lines: [
        {
          dishId: dish!.id,
          selection,
          quantity: 1,
          note: "",
          expectedUnitMinor: unit,
        },
      ],
    },
    menu,
    1,
    allScope,
    ctx,
    "admin",
    at,
  );
  await transitionOrder(
    allScope,
    created.id,
    {
      expected: "preparing",
      to: "ready",
    },
    ctx,
    new Date(at.getTime() + 1000),
  );
  const tenders =
    kind === "card"
      ? [
          {
            kind: "card" as const,
            amountMinor: created.totalMinor,
            cardLast4: "4242",
          },
        ]
      : [{ kind, amountMinor: created.totalMinor }];
  await transitionOrder(
    allScope,
    created.id,
    {
      expected: "ready",
      to: "completed",
      tenders,
    },
    ctx,
    new Date(at.getTime() + 2000),
  );
  return created;
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sushinaa-settlement-print-"));
  process.env.CMS_DATABASE_URL = `file:${dir}/test.db`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  ({ db, initDb } = await import("../src/cms/db"));
  ({ createStaffOrder } = await import("../src/ordering/staff-create"));
  ({ transitionOrder } = await import("../src/ordering/orders"));
  ({
    claimSettlementPrint,
    confirmSettlementPrint,
    claimPrint,
    confirmPrint,
    releasePrintClaim,
    PRINT_CLAIM_MS,
  } = await import("../src/ordering/printing"));
  await initDb();
  await db.execute({
    sql: "INSERT OR REPLACE INTO menu (id, revision, content) VALUES (1, 1, ?)",
    args: [JSON.stringify(menu)],
  });
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("settlement print claims once for a paid order and rejects a second auto claim", async () => {
  const now = new Date("2026-05-01T10:00:00.000Z");
  const order = await punchAndSettle("Q111", now, "cash");
  const first = await claimSettlementPrint(allScope, order.id, "auto", now);
  assert.ok(first.claimId);
  await assert.rejects(
    () =>
      claimSettlementPrint(
        allScope,
        order.id,
        "auto",
        new Date(now.getTime() + 1000),
      ),
    /PRINT_IN_PROGRESS/,
  );
  await confirmSettlementPrint(
    allScope,
    order.id,
    first.claimId,
    ctx,
    new Date(now.getTime() + 2000),
  );
  await assert.rejects(
    () =>
      claimSettlementPrint(
        allScope,
        order.id,
        "auto",
        new Date(now.getTime() + 3000),
      ),
    /ALREADY_PRINTED/,
  );
  const again = await claimSettlementPrint(
    allScope,
    order.id,
    "reprint",
    new Date(now.getTime() + 4000),
  );
  await confirmSettlementPrint(
    allScope,
    order.id,
    again.claimId,
    ctx,
    new Date(now.getTime() + 5000),
  );
  const row = (
    await db.execute({
      sql: "SELECT settlement_printed_at, print_count FROM orders WHERE id=?",
      args: [order.id],
    })
  ).rows[0];
  assert.ok(row.settlement_printed_at);
  assert.equal(Number(row.print_count), 0);
});

test("kitchen print stream stays independent from settlement print", async () => {
  const now = new Date("2026-05-01T11:00:00.000Z");
  const order = await punchAndSettle("Q222", now, "card");
  const kitchen = await claimPrint(allScope, order.id, "manual", now);
  await confirmPrint(
    allScope,
    order.id,
    kitchen.claimId,
    ctx,
    new Date(now.getTime() + 1000),
  );
  const settlement = await claimSettlementPrint(
    allScope,
    order.id,
    "manual",
    new Date(now.getTime() + 2000),
  );
  await confirmSettlementPrint(
    allScope,
    order.id,
    settlement.claimId,
    ctx,
    new Date(now.getTime() + 3000),
  );
  const row = (
    await db.execute({
      sql: "SELECT print_count, printed_at, settlement_printed_at FROM orders WHERE id=?",
      args: [order.id],
    })
  ).rows[0];
  assert.equal(Number(row.print_count), 1);
  assert.ok(row.printed_at);
  assert.ok(row.settlement_printed_at);
});

test("stale settlement claims can be reclaimed", async () => {
  const now = new Date("2026-05-01T12:00:00.000Z");
  const order = await punchAndSettle("Q333", now, "sadad_app");
  await claimSettlementPrint(allScope, order.id, "auto", now);
  const later = new Date(now.getTime() + PRINT_CLAIM_MS + 1000);
  const reclaimed = await claimSettlementPrint(
    allScope,
    order.id,
    "auto",
    later,
  );
  assert.ok(reclaimed.claimId);
});

test("settlement receipt model labels Copy 3 and payment method", async () => {
  const now = new Date("2026-05-01T13:00:00.000Z");
  const order = await punchAndSettle("Q444", now, "cash");
  const row = (
    await db.execute({
      sql: "SELECT * FROM orders WHERE id=?",
      args: [order.id],
    })
  ).rows[0];
  const model = settlementReceiptModel(
    row,
    [],
    [{ kind: "cash", amountMinor: order.totalMinor }],
    { receivedMinor: order.totalMinor + 1500, changeMinor: 1500 },
  );
  assert.equal(model.banner, SETTLEMENT_COPY_BANNER);
  assert.equal(model.paymentMethod, "Cash");
  assert.equal(model.settlementStatus, "Paid");
  assert.ok(model.received);
  assert.ok(model.changeDue);
  assert.equal(model.cashier, "admin");
});

test("releasePrintClaim clears only the matching claim so another tablet can immediately retry", async () => {
  const now = new Date("2026-05-01T14:00:00.000Z");
  const order = await punchAndSettle("Q555", now, "cash");
  const first = await claimPrint(allScope, order.id, "auto", now);
  // A mismatched claimId must not release the live claim.
  assert.deepEqual(
    await releasePrintClaim(
      allScope,
      order.id,
      "00000000-0000-4000-8000-000000000000",
    ),
    { released: false },
  );
  await assert.rejects(
    claimPrint(allScope, order.id, "auto", now),
    (err: unknown) =>
      err instanceof Error &&
      "code" in err &&
      (err as { code: string }).code === "PRINT_IN_PROGRESS",
  );
  // Matching claimId releases cleanly and allows immediate reclaim without waiting for TTL.
  assert.deepEqual(await releasePrintClaim(allScope, order.id, first.claimId), {
    released: true,
  });
  const retry = await claimPrint(allScope, order.id, "auto", now);
  assert.ok(retry.claimId);
  assert.notEqual(retry.claimId, first.claimId);
});
