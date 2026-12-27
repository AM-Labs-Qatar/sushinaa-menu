import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { menuSchema } from "../src/cms/schema";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import { withOrderingMode } from "../src/branches/ordering-modes";
import { orderQuery } from "../src/ordering/contracts";
import { prepareTestDb } from "./helpers/test-db";

let db: (typeof import("../src/cms/db"))["db"];
let initDb: (typeof import("../src/cms/db"))["initDb"];
let saveMenu: (typeof import("../src/cms/repository"))["saveMenu"];
let createStaffOrder: (typeof import("../src/ordering/staff-create"))["createStaffOrder"];
let claimPrint: (typeof import("../src/ordering/printing"))["claimPrint"];
let confirmPrint: (typeof import("../src/ordering/printing"))["confirmPrint"];
let PRINT_CLAIM_MS: number;
let applyOrderEdit: (typeof import("../src/ordering/order-edits"))["applyOrderEdit"];
let listOrders: (typeof import("../src/ordering/orders"))["listOrders"];
let transitionOrder: (typeof import("../src/ordering/orders"))["transitionOrder"];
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
          // Always open in this fixture. The test exercises amended printing,
          // not opening hours, and the staff-create gate refuses a punch
          // outside the branch's real hours. With real hours the suite fails
          // whenever it runs while Down Town is closed (e.g. Friday morning).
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

async function punchOrder(plate: string, at: Date) {
  const created = await createStaffOrder(
    {
      branchId: "down-town",
      plate,
      phone: "",
      instructions: "",
      couponCode: "",
      idempotencyKey: `key-${plate}-${at.getTime()}`,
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
  return created.id;
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sushinaa-amended-print-"));
  process.env.CMS_DATABASE_URL = `file:${dir}/test.db`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  ({ db, initDb } = await import("../src/cms/db"));
  ({ saveMenu } = await import("../src/cms/repository"));
  ({ createStaffOrder } = await import("../src/ordering/staff-create"));
  ({ claimPrint, confirmPrint, PRINT_CLAIM_MS } =
    await import("../src/ordering/printing"));
  ({ applyOrderEdit } = await import("../src/ordering/order-edits"));
  ({ listOrders, transitionOrder } = await import("../src/ordering/orders"));
  await initDb();
  await db.execute({
    sql: "INSERT OR REPLACE INTO menu (id, revision, content) VALUES (1, 1, ?)",
    args: [JSON.stringify(menu)],
  });
  void saveMenu;
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("editing an already-printed active order queues one coalesced amended reprint and clears on confirm", async () => {
  const now = new Date();
  const id = await punchOrder("Q11111", now);

  // Initial print
  const initialClaim = await claimPrint(allScope, id, "auto", now);
  await confirmPrint(
    allScope,
    id,
    initialClaim.claimId,
    ctx,
    new Date(now.getTime() + 1000),
  );

  // Two rapid edits
  const edit1At = new Date(now.getTime() + 2000);
  const edit2At = new Date(now.getTime() + 3000);
  await applyOrderEdit(
    allScope,
    id,
    { kind: "qty", lineId: "L0", quantity: 2, reasonCode: "customer_request" },
    ctx,
    "admin",
    edit1At,
  );
  await applyOrderEdit(
    allScope,
    id,
    {
      kind: "order_discount",
      mode: "percent",
      bp: 1000,
      reasonCode: "goodwill",
    },
    ctx,
    "admin",
    edit2At,
  );

  const listed = await listOrders(
    allScope,
    orderQuery.parse({
      amendedSince: new Date(now.getTime() + 1500).toISOString(),
    }),
  );
  assert.equal(listed.amendedCount, 1);
  assert.equal(listed.amendedPendingCount, 1);
  assert.equal(listed.amendedAutoPrint.length, 1);
  assert.equal(listed.amendedAutoPrint[0].id, id);

  // Single amended claim + confirm clears the queue
  const amendedClaim = await claimPrint(
    allScope,
    id,
    "amended",
    new Date(now.getTime() + 4000),
  );
  await confirmPrint(
    allScope,
    id,
    amendedClaim.claimId,
    ctx,
    new Date(now.getTime() + 5000),
  );

  const afterConfirm = await listOrders(allScope, orderQuery.parse({}));
  assert.equal(afterConfirm.amendedPendingCount, 0);
  assert.equal(afterConfirm.amendedAutoPrint.length, 0);
});

test("an edit arriving during an in-flight print stays queued for a follow-up amended reprint", async () => {
  const now = new Date();
  const id = await punchOrder("Q22222", now);

  const c1 = await claimPrint(allScope, id, "auto", now);
  await confirmPrint(
    allScope,
    id,
    c1.claimId,
    ctx,
    new Date(now.getTime() + 1000),
  );

  await applyOrderEdit(
    allScope,
    id,
    { kind: "qty", lineId: "L0", quantity: 2, reasonCode: "customer_request" },
    ctx,
    "admin",
    new Date(now.getTime() + 2000),
  );
  const c2 = await claimPrint(
    allScope,
    id,
    "amended",
    new Date(now.getTime() + 3000),
  );

  // Edit arrives AFTER claim c2 was taken, BEFORE c2 confirms
  await applyOrderEdit(
    allScope,
    id,
    {
      kind: "order_discount",
      mode: "percent",
      bp: 500,
      reasonCode: "goodwill",
    },
    ctx,
    "admin",
    new Date(now.getTime() + 3500),
  );
  await confirmPrint(
    allScope,
    id,
    c2.claimId,
    ctx,
    new Date(now.getTime() + 4000),
  );

  const listed = await listOrders(allScope, orderQuery.parse({}));
  assert.ok(
    listed.amendedAutoPrint.some((row) => row.id === id),
    "edit during in-flight print must re-enter queue",
  );

  const c3 = await claimPrint(
    allScope,
    id,
    "amended",
    new Date(now.getTime() + 5000),
  );
  await confirmPrint(
    allScope,
    id,
    c3.claimId,
    ctx,
    new Date(now.getTime() + 6000),
  );
  const cleared = await listOrders(allScope, orderQuery.parse({}));
  assert.equal(
    cleared.amendedAutoPrint.some((row) => row.id === id),
    false,
  );
});

test("stale auto-print claims expire after PRINT_CLAIM_MS and can be reclaimed", async () => {
  const now = new Date();
  const id = await punchOrder("Q33333", now);

  // Claim initial auto-print, simulate tab dying without confirmPrint
  await claimPrint(allScope, id, "auto", now);
  await assert.rejects(
    () => claimPrint(allScope, id, "auto", new Date(now.getTime() + 1000)),
    /PRINT_IN_PROGRESS/,
  );

  // After PRINT_CLAIM_MS, a second tab can reclaim it
  const later = new Date(now.getTime() + PRINT_CLAIM_MS + 1000);
  const reclaimed = await claimPrint(allScope, id, "auto", later);
  await confirmPrint(
    allScope,
    id,
    reclaimed.claimId,
    ctx,
    new Date(later.getTime() + 1000),
  );
});

test("completed and cancelled orders do not enter amendedAutoPrint", async () => {
  const now = new Date();
  const id = await punchOrder("Q44444", now);

  const c1 = await claimPrint(allScope, id, "auto", now);
  await confirmPrint(
    allScope,
    id,
    c1.claimId,
    ctx,
    new Date(now.getTime() + 1000),
  );
  await applyOrderEdit(
    allScope,
    id,
    {
      kind: "order_discount",
      mode: "percent",
      bp: 1000,
      reasonCode: "goodwill",
    },
    ctx,
    "admin",
    new Date(now.getTime() + 2000),
  );

  await transitionOrder(
    allScope,
    id,
    { expected: "preparing", to: "cancelled", reason: "customer_request" },
    ctx,
    new Date(now.getTime() + 3000),
    "admin",
  );

  const listed = await listOrders(allScope, orderQuery.parse({}));
  assert.equal(
    listed.amendedAutoPrint.some((row) => row.id === id),
    false,
  );
  assert.equal(listed.amendedPendingCount, 0);
});
