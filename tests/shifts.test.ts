import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareTestDb } from "./helpers/test-db";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { menuSchema } from "../src/cms/schema";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import { withOrderingMode } from "../src/branches/ordering-modes";

const nodeRequire = createRequire(import.meta.url);
const STAFF_TOK = "shift-staff-tok";
const ADMIN_TOK = "shift-admin-tok";

let db: (typeof import("../src/cms/db"))["db"];
let initDb: (typeof import("../src/cms/db"))["initDb"];
let createStaffOrder: (typeof import("../src/ordering/staff-create"))["createStaffOrder"];
let transitionOrder: (typeof import("../src/ordering/orders"))["transitionOrder"];
let voidOrder: (typeof import("../src/ordering/order-void"))["voidOrder"];
let applyOrderEdit: (typeof import("../src/ordering/order-edits"))["applyOrderEdit"];
let settleAdjustment: (typeof import("../src/ordering/order-edits"))["settleAdjustment"];
let openShift: (typeof import("../src/ordering/shifts"))["openShift"];
let closeShift: (typeof import("../src/ordering/shifts"))["closeShift"];
let closeBusinessDay: (typeof import("../src/ordering/shifts"))["closeBusinessDay"];
let getShiftState: (typeof import("../src/ordering/shifts"))["getShiftState"];
let listClosedShifts: (typeof import("../src/ordering/shifts"))["listClosedShifts"];
let getClosedShift: (typeof import("../src/ordering/shifts"))["getClosedShift"];
let getClosedBusinessDay: (typeof import("../src/ordering/shifts"))["getClosedBusinessDay"];
let recordCashMovement: (typeof import("../src/ordering/shifts"))["recordCashMovement"];
let voidCashMovement: (typeof import("../src/ordering/shifts"))["voidCashMovement"];
let listCashMovements: (typeof import("../src/ordering/shifts"))["listCashMovements"];
let listOpenOrdersForBranch: (typeof import("../src/ordering/shifts"))["listOpenOrdersForBranch"];
let listTodayShifts: (typeof import("../src/ordering/shifts"))["listTodayShifts"];
let getXReport: (typeof import("../src/ordering/shifts"))["getXReport"];
let listClosedBusinessDays: (typeof import("../src/ordering/shifts"))["listClosedBusinessDays"];
let opsRoute: typeof import("../src/app/api/admin/operations/route");
let shiftsRoute: typeof import("../src/app/api/admin/shifts/route");
let openOrdersRoute: typeof import("../src/app/api/admin/shifts/open-orders/route");
let xReportRoute: typeof import("../src/app/api/admin/shifts/x-report/route");
let cashMovementsRoute: typeof import("../src/app/api/admin/shifts/[id]/cash-movements/route");
let voidCashMovementRoute: typeof import("../src/app/api/admin/shifts/[id]/cash-movements/[movementId]/void/route");
let setSupervisorPin: (typeof import("../src/ordering/supervisor-approval"))["setSupervisorPin"];
let verifySupervisorPin: (typeof import("../src/ordering/supervisor-approval"))["verifySupervisorPin"];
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
const ctx = { actor: "cashier1", ip: "127.0.0.1", userAgent: "test" };
const ctxB = { actor: "cashier2", ip: "127.0.0.1", userAgent: "test" };
const adminCtx = { actor: "shift-admin", ip: "127.0.0.1", userAgent: "test" };
const dtScope = { kind: "branch" as const, branchId: "down-town" as const };

function setCookie(token: string) {
  const headers = nodeRequire("next/headers") as { cookies: unknown };
  headers.cookies = async () => ({
    get: (name: string) =>
      name === "sushinaa-admin" ? { value: token } : undefined,
  });
}

async function punchAndCollect(
  plate: string,
  key: string,
  at: Date,
  tender: { kind: "cash" | "card"; amountMinor: number; cardLast4?: string },
  actor = ctx,
) {
  const order = await createStaffOrder(
    {
      branchId: "down-town",
      plate,
      phone: "",
      instructions: "",
      couponCode: "",
      idempotencyKey: key,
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
    dtScope,
    actor,
    actor.actor,
    at,
  );
  await transitionOrder(
    dtScope,
    order.id,
    { expected: "preparing", to: "completed", tenders: [tender] },
    actor,
    new Date(at.getTime() + 60_000),
    "branch_staff",
  );
  return order;
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sushinaa-shifts-"));
  process.env.CMS_DATABASE_URL = `file:${dir}/test.db`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  ({ db, initDb } = await import("../src/cms/db"));
  ({ createStaffOrder } = await import("../src/ordering/staff-create"));
  ({ transitionOrder } = await import("../src/ordering/orders"));
  ({ voidOrder } = await import("../src/ordering/order-void"));
  ({ applyOrderEdit, settleAdjustment } =
    await import("../src/ordering/order-edits"));
  ({
    openShift,
    closeShift,
    closeBusinessDay,
    getShiftState,
    listClosedShifts,
    getClosedShift,
    getClosedBusinessDay,
    recordCashMovement,
    voidCashMovement,
    listCashMovements,
    listOpenOrdersForBranch,
    listTodayShifts,
    getXReport,
    listClosedBusinessDays,
  } = await import("../src/ordering/shifts"));
  opsRoute = await import("../src/app/api/admin/operations/route");
  shiftsRoute = await import("../src/app/api/admin/shifts/route");
  openOrdersRoute =
    await import("../src/app/api/admin/shifts/open-orders/route");
  xReportRoute = await import("../src/app/api/admin/shifts/x-report/route");
  cashMovementsRoute =
    await import("../src/app/api/admin/shifts/[id]/cash-movements/route");
  voidCashMovementRoute =
    await import("../src/app/api/admin/shifts/[id]/cash-movements/[movementId]/void/route");
  ({ setSupervisorPin, verifySupervisorPin } =
    await import("../src/ordering/supervisor-approval"));
  await initDb();
  await db.execute({
    sql: "INSERT OR REPLACE INTO menu (id, revision, content) VALUES (1, 1, ?)",
    args: [JSON.stringify(menu)],
  });
  const now = new Date().toISOString();
  const expires = Date.now() + 3600_000;
  for (const [id, username, role, branch, tok] of [
    [randomUUID(), "shift-admin", "admin", null, ADMIN_TOK],
    [randomUUID(), "shift-staff", "branch_staff", "down-town", STAFF_TOK],
  ] as const) {
    await db.execute({
      sql: "INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,created_at,updated_at) VALUES (?,?,?,?,?,1,?,?)",
      args: [id, username, "hash", role, branch, now, now],
    });
    await db.execute({
      sql: "INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,1,?,?)",
      args: [createHash("sha256").update(tok).digest("hex"), id, expires, now],
    });
  }
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("close shift leaves the business day open so a second cashier can open the same day", async () => {
  const t0 = new Date("2026-10-23T12:00:00Z");
  const shiftA = await openShift(
    dtScope,
    { branchId: "down-town", openingFloatMinor: 50000 },
    ctx,
    t0,
  );
  assert.equal(shiftA.status, "open");

  await assert.rejects(
    () =>
      openShift(
        dtScope,
        { branchId: "down-town", openingFloatMinor: 10000 },
        ctx,
        new Date(t0.getTime() + 1000),
      ),
    /SHIFT_ALREADY_OPEN/,
  );

  const oCash = await punchAndCollect(
    "Q10001",
    "sh-1",
    new Date("2026-10-23T12:05:00Z"),
    { kind: "cash", amountMinor: unit },
  );
  await punchAndCollect("Q10002", "sh-2", new Date("2026-10-23T12:10:00Z"), {
    kind: "card",
    amountMinor: unit,
    cardLast4: "4242",
  });
  const oRefund = await punchAndCollect(
    "Q10003",
    "sh-3",
    new Date("2026-10-23T12:12:00Z"),
    { kind: "cash", amountMinor: unit },
  );
  await voidOrder(
    { kind: "all" },
    oRefund.id,
    { reason: "staff_error" },
    ctx,
    "admin",
  );
  await db.execute({
    sql: "UPDATE orders SET voided_at=? WHERE id=?",
    args: ["2026-10-23T12:14:00.000Z", oRefund.id],
  });

  const state = await getShiftState(
    dtScope,
    "down-town",
    new Date("2026-10-23T12:15:00Z"),
  );
  assert.equal("preview" in state, false);
  for (const token of [STAFF_TOK, ADMIN_TOK]) {
    setCookie(token);
    const shiftRes = await shiftsRoute.GET(
      new Request("http://localhost/api/admin/shifts?branch=down-town"),
    );
    assert.equal(shiftRes.status, 200);
    const shiftBody = (await shiftRes.json()) as Record<string, unknown>;
    assert.equal("preview" in shiftBody, false);
    const open = shiftBody.openShift as Record<string, unknown> | null;
    assert.ok(open);
    for (const key of [
      "expectedCashMinor",
      "cashMinor",
      "cardMinor",
      "orderCount",
    ]) {
      assert.equal(key in shiftBody, false);
      assert.equal(key in open, false);
    }
  }

  const closedA = await closeShift(
    dtScope,
    shiftA.id,
    {
      countedCashMinor: 50000 + unit,
      countedCardMinor: unit,
      note: "Handover",
    },
    ctx,
    new Date("2026-10-23T12:20:00Z"),
  );
  assert.equal(closedA.status, "closed");
  assert.equal(closedA.summary?.orderCount, 2);
  assert.equal(closedA.summary?.cashMinor, unit);
  assert.equal(closedA.summary?.cardMinor, unit);
  assert.equal(closedA.summary?.refundCount, 1);
  assert.equal(closedA.summary?.refundMinor, unit);
  assert.equal(closedA.summary?.expectedCashMinor, 50000 + unit);
  assert.equal(closedA.summary?.overShortMinor, 0);
  assert.equal(closedA.summary?.countedCardMinor, unit);
  assert.equal(closedA.summary?.cardOverShortMinor, 0);
  assert.equal(closedA.summary?.countedDenominations, null);

  const dayRowsAfterShift = await db.execute({
    sql: `SELECT COUNT(*) AS n FROM business_day_closes WHERE branch_id=? AND business_date=?`,
    args: ["down-town", "2026-10-23"],
  });
  assert.equal(Number(dayRowsAfterShift.rows[0].n), 0);

  await voidOrder(
    { kind: "all" },
    oCash.id,
    { reason: "staff_error" },
    ctx,
    "admin",
  );
  const stored = await getClosedShift("admin", shiftA.id);
  assert.equal(stored.summary?.orderCount, 2);
  assert.equal(stored.summary?.cashMinor, unit);

  const afterShiftClose = await getShiftState(
    dtScope,
    "down-town",
    new Date("2026-10-23T13:00:00Z"),
  );
  assert.equal(afterShiftClose.openShift, null);
  assert.equal(afterShiftClose.businessDate, "2026-10-23");
  assert.equal(afterShiftClose.dayClosed, null);
  assert.equal(afterShiftClose.previousClosingCashMinor, 50000 + unit);

  const shiftB = await openShift(
    dtScope,
    { branchId: "down-town", openingFloatMinor: 50000 + unit },
    ctxB,
    new Date("2026-10-23T13:05:00Z"),
  );
  assert.equal(shiftB.businessDate, "2026-10-23");
  assert.equal(shiftB.openedBy, "cashier2");

  await punchAndCollect(
    "Q10004",
    "sh-4",
    new Date("2026-10-23T13:10:00Z"),
    { kind: "card", amountMinor: unit, cardLast4: "1111" },
    ctxB,
  );

  const closedB = await closeShift(
    dtScope,
    shiftB.id,
    { countedCashMinor: 50000 + unit },
    ctxB,
    new Date("2026-10-23T18:00:00Z"),
  );
  assert.equal(closedB.summary?.orderCount, 1);
  assert.equal(closedB.summary?.cardMinor, unit);

  await assert.rejects(
    () =>
      closeBusinessDay(
        dtScope,
        { branchId: "down-town" },
        adminCtx,
        "branch_staff",
        new Date("2026-10-23T18:30:00Z"),
      ),
    /FORBIDDEN/,
  );

  const day = await closeBusinessDay(
    dtScope,
    { branchId: "down-town" },
    adminCtx,
    "admin",
    new Date("2026-10-23T18:30:00Z"),
  );
  assert.equal(day.businessDate, "2026-10-23");
  assert.equal(day.summary.shiftCount, 2);
  assert.equal(day.summary.orderCount, 3);
  assert.equal(day.summary.cashMinor, unit);
  assert.equal(day.summary.cardMinor, unit * 2);
  assert.equal(day.summary.refundCount, 1);
  assert.equal(day.summary.shifts.length, 2);

  const dayState = await getShiftState(
    dtScope,
    "down-town",
    new Date("2026-10-23T19:00:00Z"),
  );
  assert.equal(dayState.dayClosed?.id, day.id);

  await assert.rejects(
    () =>
      openShift(
        dtScope,
        { branchId: "down-town", openingFloatMinor: 10000 },
        ctx,
        new Date("2026-10-23T19:05:00Z"),
      ),
    /DAY_ALREADY_CLOSED/,
  );

  await assert.rejects(
    () =>
      closeBusinessDay(
        dtScope,
        { branchId: "down-town" },
        adminCtx,
        "admin",
        new Date("2026-10-23T19:10:00Z"),
      ),
    /DAY_ALREADY_CLOSED/,
  );

  const storedDay = await getClosedBusinessDay("admin", day.id);
  assert.equal(storedDay.summary.shiftCount, 2);

  const nextDayShift = await openShift(
    dtScope,
    { branchId: "down-town", openingFloatMinor: 50000 + unit },
    ctx,
    new Date("2026-10-24T03:00:00Z"),
  );
  assert.equal(nextDayShift.businessDate, "2026-10-24");
  await closeShift(
    dtScope,
    nextDayShift.id,
    { countedCashMinor: 50000 + unit },
    ctx,
    new Date("2026-10-24T19:00:00Z"),
  );

  const alThumama = {
    kind: "branch" as const,
    branchId: "al-thumama" as const,
  };
  const missedYesterday = await openShift(
    alThumama,
    { branchId: "al-thumama", openingFloatMinor: 10000 },
    ctx,
    new Date("2026-10-20T12:00:00Z"),
  );
  await closeShift(
    alThumama,
    missedYesterday.id,
    { countedCashMinor: 10000 },
    ctx,
    new Date("2026-10-21T03:05:00Z"),
  );
  const openedToday = await openShift(
    alThumama,
    { branchId: "al-thumama", openingFloatMinor: 10000 },
    ctx,
    new Date("2026-10-21T03:10:00Z"),
  );
  assert.equal(openedToday.businessDate, "2026-10-21");
});

test("closing the business day rejects an open shift and empty days", async () => {
  const scope = { kind: "branch" as const, branchId: "west-bay" as const };
  await assert.rejects(
    () =>
      closeBusinessDay(
        scope,
        { branchId: "west-bay" },
        adminCtx,
        "admin",
        new Date("2026-11-01T18:00:00Z"),
      ),
    /DAY_NO_SHIFTS/,
  );

  const open = await openShift(
    scope,
    { branchId: "west-bay", openingFloatMinor: 1000 },
    ctx,
    new Date("2026-11-01T10:00:00Z"),
  );
  await assert.rejects(
    () =>
      closeBusinessDay(
        scope,
        { branchId: "west-bay" },
        adminCtx,
        "admin",
        new Date("2026-11-01T18:00:00Z"),
      ),
    /DAY_HAS_OPEN_SHIFT/,
  );
  await closeShift(
    scope,
    open.id,
    { countedCashMinor: 1000 },
    ctx,
    new Date("2026-11-01T18:05:00Z"),
  );
  await closeBusinessDay(
    scope,
    { branchId: "west-bay" },
    adminCtx,
    "admin",
    new Date("2026-11-01T18:10:00Z"),
  );
});

test("voided paid orders count in the shift whose voided_at window contains the void", async () => {
  const scope = dtScope;
  const shiftA = await openShift(
    scope,
    { branchId: "down-town", openingFloatMinor: 10000 },
    ctx,
    new Date("2026-10-25T08:00:00Z"),
  );
  const order = await createStaffOrder(
    {
      branchId: "down-town",
      plate: "Q20001",
      phone: "",
      instructions: "",
      couponCode: "",
      idempotencyKey: "void-win-1",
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
    scope,
    ctx,
    "cashier1",
    new Date("2026-10-25T08:10:00Z"),
  );
  await transitionOrder(
    scope,
    order.id,
    {
      expected: "preparing",
      to: "completed",
      tenders: [{ kind: "cash", amountMinor: unit }],
    },
    ctx,
    new Date("2026-10-25T08:11:00Z"),
    "branch_staff",
  );
  const closedA = await closeShift(
    scope,
    shiftA.id,
    { countedCashMinor: 10000 + unit },
    ctx,
    new Date("2026-10-25T09:00:00Z"),
  );
  assert.equal(closedA.summary?.orderCount, 1);
  assert.equal(closedA.summary?.refundCount, 0);

  const shiftB = await openShift(
    scope,
    { branchId: "down-town", openingFloatMinor: 10000 + unit },
    ctxB,
    new Date("2026-10-25T09:05:00Z"),
  );
  await voidOrder(
    { kind: "all" },
    order.id,
    { reason: "staff_error" },
    ctx,
    "admin",
  );
  await db.execute({
    sql: "UPDATE orders SET voided_at=? WHERE id=?",
    args: ["2026-10-25T09:20:00.000Z", order.id],
  });
  const closedB = await closeShift(
    scope,
    shiftB.id,
    { countedCashMinor: 10000 + unit },
    ctxB,
    new Date("2026-10-25T10:00:00Z"),
  );
  assert.equal(closedB.summary?.orderCount, 0);
  assert.equal(closedB.summary?.refundCount, 1);
  assert.equal(closedB.summary?.refundMinor, unit);
});

test("settled cash-back adjustments count in shift and day refund totals and reduce expected cash", async () => {
  const scope = dtScope;
  const shift = await openShift(
    scope,
    { branchId: "down-town", openingFloatMinor: 20000 },
    ctx,
    new Date("2026-10-26T08:00:00Z"),
  );
  // Paid preparing order with full cash tender already collected, then edited down and cash returned.
  const order = await createStaffOrder(
    {
      branchId: "down-town",
      plate: "Q30001",
      phone: "",
      instructions: "",
      couponCode: "",
      idempotencyKey: "cashback-1",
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
    scope,
    ctx,
    "cashier1",
    new Date("2026-10-26T08:10:00Z"),
  );
  await db.execute({
    sql: "UPDATE orders SET paid_at=?, payment_method=? WHERE id=?",
    args: ["2026-10-26T08:11:00.000Z", "cash", order.id],
  });
  await db.execute({
    sql: "INSERT INTO order_tenders (id, order_id, kind, amount_minor, created_at) VALUES (?,?,?,?,?)",
    args: [randomUUID(), order.id, "cash", unit, "2026-10-26T08:11:00.000Z"],
  });
  await applyOrderEdit(
    scope,
    order.id,
    {
      kind: "line_price",
      lineId: "L0",
      unitMinor: unit - 100,
      reasonCode: "goodwill",
    },
    adminCtx,
    "admin",
    new Date("2026-10-26T08:12:00Z"),
  );
  const adjustment = (
    await db.execute({
      sql: "SELECT id, amount_minor FROM order_adjustments WHERE order_id=?",
      args: [order.id],
    })
  ).rows[0];
  assert.equal(Number(adjustment.amount_minor), 100);
  await settleAdjustment(
    scope,
    order.id,
    String(adjustment.id),
    adminCtx,
    new Date("2026-10-26T08:13:00Z"),
  );

  const closed = await closeShift(
    scope,
    shift.id,
    { countedCashMinor: 20000 + unit - 100 },
    ctx,
    new Date("2026-10-26T09:00:00Z"),
  );
  assert.equal(closed.summary?.refundCount, 1);
  assert.equal(closed.summary?.refundMinor, 100);
  assert.equal(closed.summary?.cashBackRefundMinor, 100);
  assert.equal(closed.summary?.expectedCashMinor, 20000 + unit - 100);
  assert.equal(closed.summary?.overShortMinor, 0);

  const day = await closeBusinessDay(
    scope,
    { branchId: "down-town" },
    adminCtx,
    "admin",
    new Date("2026-10-26T09:10:00Z"),
  );
  assert.equal(day.summary.refundCount, 1);
  assert.equal(day.summary.refundMinor, 100);
});

test("cross-shift settled cash-back reduces the settling shift cash without double-counting full refunds", async () => {
  const scope = dtScope;
  const shift1 = await openShift(
    scope,
    { branchId: "down-town", openingFloatMinor: 10000 },
    ctx,
    new Date("2026-10-29T08:00:00Z"),
  );
  const kept = await createStaffOrder(
    {
      branchId: "down-town",
      plate: "Q30101",
      phone: "",
      instructions: "",
      couponCode: "",
      idempotencyKey: "cashback-cross-1",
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
    scope,
    ctx,
    "cashier1",
    new Date("2026-10-29T08:10:00Z"),
  );
  const refunded = await createStaffOrder(
    {
      branchId: "down-town",
      plate: "Q30102",
      phone: "",
      instructions: "",
      couponCode: "",
      idempotencyKey: "cashback-cross-2",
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
    scope,
    ctx,
    "cashier1",
    new Date("2026-10-29T08:20:00Z"),
  );
  for (const [o, paidAt] of [
    [kept, "2026-10-29T08:11:00.000Z"],
    [refunded, "2026-10-29T08:21:00.000Z"],
  ] as const) {
    await db.execute({
      sql: "UPDATE orders SET paid_at=?, payment_method=? WHERE id=?",
      args: [paidAt, "cash", o.id],
    });
    await db.execute({
      sql: "INSERT INTO order_tenders (id, order_id, kind, amount_minor, created_at) VALUES (?,?,?,?,?)",
      args: [randomUUID(), o.id, "cash", unit, paidAt],
    });
  }
  await closeShift(
    scope,
    shift1.id,
    { countedCashMinor: 10000 + unit * 2 },
    ctx,
    new Date("2026-10-29T10:00:00Z"),
  );

  const shift2 = await openShift(
    scope,
    { branchId: "down-town", openingFloatMinor: 10000 },
    ctxB,
    new Date("2026-10-29T11:00:00Z"),
  );
  // Partial cash-back settled in Shift 2 for an order paid in Shift 1.
  await applyOrderEdit(
    scope,
    kept.id,
    {
      kind: "line_price",
      lineId: "L0",
      unitMinor: unit - 250,
      reasonCode: "goodwill",
    },
    adminCtx,
    "admin",
    new Date("2026-10-29T11:10:00Z"),
  );
  const adj1 = (
    await db.execute({
      sql: "SELECT id FROM order_adjustments WHERE order_id=?",
      args: [kept.id],
    })
  ).rows[0];
  await settleAdjustment(
    scope,
    kept.id,
    String(adj1.id),
    adminCtx,
    new Date("2026-10-29T11:15:00Z"),
  );

  // Order both adjusted AND fully voided in Shift 2: must subtract full tender once, not tender + adjustment.
  await applyOrderEdit(
    scope,
    refunded.id,
    {
      kind: "line_price",
      lineId: "L0",
      unitMinor: unit - 300,
      reasonCode: "goodwill",
    },
    adminCtx,
    "admin",
    new Date("2026-10-29T11:20:00Z"),
  );
  const adj2 = (
    await db.execute({
      sql: "SELECT id FROM order_adjustments WHERE order_id=?",
      args: [refunded.id],
    })
  ).rows[0];
  await settleAdjustment(
    scope,
    refunded.id,
    String(adj2.id),
    adminCtx,
    new Date("2026-10-29T11:25:00Z"),
  );
  await voidOrder(
    scope,
    refunded.id,
    { reason: "staff_error", refundHandled: true },
    adminCtx,
    "admin",
  );
  await db.execute({
    sql: "UPDATE orders SET voided_at=? WHERE id=?",
    args: ["2026-10-29T11:30:00.000Z", refunded.id],
  });

  const closed2 = await closeShift(
    scope,
    shift2.id,
    { countedCashMinor: 10000 - 250 - unit },
    ctxB,
    new Date("2026-10-29T12:00:00Z"),
  );
  assert.equal(closed2.summary?.crossShiftCashRefundMinor, unit);
  assert.equal(closed2.summary?.cashBackRefundMinor, 250);
  assert.equal(closed2.summary?.expectedCashMinor, 10000 - 250 - unit);
  assert.equal(closed2.summary?.overShortMinor, 0);
});

test("voiding a refunded order does not count the refund twice in shift or day reports", async () => {
  const scope = dtScope;
  const shiftA = await openShift(
    scope,
    { branchId: "down-town", openingFloatMinor: 10000 },
    ctx,
    new Date("2026-10-28T08:00:00Z"),
  );
  const order = await createStaffOrder(
    {
      branchId: "down-town",
      plate: "Q40001",
      phone: "",
      instructions: "",
      couponCode: "",
      idempotencyKey: "refund-void-1",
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
    scope,
    ctx,
    "cashier1",
    new Date("2026-10-28T08:10:00Z"),
  );
  await transitionOrder(
    scope,
    order.id,
    {
      expected: "preparing",
      to: "completed",
      tenders: [{ kind: "cash", amountMinor: unit }],
    },
    ctx,
    new Date("2026-10-28T08:11:00Z"),
    "branch_staff",
  );
  const closedA = await closeShift(
    scope,
    shiftA.id,
    { countedCashMinor: 10000 + unit },
    ctx,
    new Date("2026-10-28T09:00:00Z"),
  );
  assert.equal(closedA.summary?.refundCount, 0);

  const shiftB = await openShift(
    scope,
    { branchId: "down-town", openingFloatMinor: 10000 + unit },
    ctxB,
    new Date("2026-10-28T09:05:00Z"),
  );
  await transitionOrder(
    scope,
    order.id,
    { expected: "completed", to: "refunded", reason: "staff_error" },
    adminCtx,
    new Date("2026-10-28T09:20:00Z"),
    "admin",
  );
  const closedB = await closeShift(
    scope,
    shiftB.id,
    { countedCashMinor: 10000 },
    ctxB,
    new Date("2026-10-28T10:00:00Z"),
  );
  assert.equal(closedB.summary?.refundCount, 1);
  assert.equal(closedB.summary?.refundMinor, unit);

  const shiftC = await openShift(
    scope,
    { branchId: "down-town", openingFloatMinor: 10000 },
    ctx,
    new Date("2026-10-28T10:05:00Z"),
  );
  await voidOrder(
    { kind: "all" },
    order.id,
    { reason: "staff_error" },
    adminCtx,
    "admin",
  );
  await db.execute({
    sql: "UPDATE orders SET voided_at=? WHERE id=?",
    args: ["2026-10-28T10:20:00.000Z", order.id],
  });
  const closedC = await closeShift(
    scope,
    shiftC.id,
    { countedCashMinor: 10000 },
    ctx,
    new Date("2026-10-28T11:00:00Z"),
  );
  assert.equal(closedC.summary?.refundCount, 0);
  assert.equal(closedC.summary?.refundMinor, 0);

  const day = await closeBusinessDay(
    scope,
    { branchId: "down-town" },
    adminCtx,
    "admin",
    new Date("2026-10-28T11:10:00Z"),
  );
  assert.equal(day.summary.refundCount, 1);
  assert.equal(day.summary.refundMinor, unit);
});

test("legacy closed-shift JSON without refund fields consolidates as zero, not NaN", async () => {
  const scope = dtScope;
  const shift = await openShift(
    scope,
    { branchId: "down-town", openingFloatMinor: 5000 },
    ctx,
    new Date("2026-10-27T08:00:00Z"),
  );
  await closeShift(
    scope,
    shift.id,
    { countedCashMinor: 5000 },
    ctx,
    new Date("2026-10-27T09:00:00Z"),
  );
  await db.execute({
    sql: `UPDATE cashier_shifts SET summary_json=? WHERE id=?`,
    args: [
      JSON.stringify({
        orderCount: 0,
        posOrderCount: 0,
        cashMinor: 0,
        cardMinor: 0,
        sadadPosMinor: 0,
        payAtPickupCount: 0,
        payAtPickupMinor: 0,
        sadadOrderCount: 0,
        sadadMinor: 0,
        sadadOrders: [],
        totalSalesMinor: 0,
        openingFloatMinor: 5000,
        expectedCashMinor: 5000,
        countedCashMinor: 5000,
        overShortMinor: 0,
      }),
      shift.id,
    ],
  });
  const stored = await getClosedShift("admin", shift.id);
  assert.equal(stored.summary?.refundCount, 0);
  assert.equal(stored.summary?.refundMinor, 0);
  const day = await closeBusinessDay(
    scope,
    { branchId: "down-town" },
    adminCtx,
    "admin",
    new Date("2026-10-27T09:10:00Z"),
  );
  assert.equal(day.summary.refundCount, 0);
  assert.equal(day.summary.refundMinor, 0);
  assert.equal(Number.isNaN(day.summary.refundMinor), false);
});

test("denomination breakdown must add up to the submitted cash amount", async () => {
  const scope = { kind: "branch" as const, branchId: "west-bay" as const };
  await assert.rejects(
    () =>
      openShift(
        scope,
        {
          branchId: "west-bay",
          openingFloatMinor: 20000,
          openingFloatDenominations: { "100": 1 },
        },
        ctx,
        new Date("2026-11-02T10:00:00Z"),
      ),
    /INVALID/,
  );
  const shift = await openShift(
    scope,
    {
      branchId: "west-bay",
      openingFloatMinor: 20000,
      openingFloatDenominations: { "200": 1 },
    },
    ctx,
    new Date("2026-11-02T10:00:00Z"),
  );
  await assert.rejects(
    () =>
      closeShift(
        scope,
        shift.id,
        { countedCashMinor: 20000, countedDenominations: { "100": 1 } },
        ctx,
        new Date("2026-11-02T11:00:00Z"),
      ),
    /INVALID/,
  );
  const closed = await closeShift(
    scope,
    shift.id,
    {
      countedCashMinor: 20000,
      countedDenominations: { "200": 1 },
      countedCardMinor: 0,
    },
    ctx,
    new Date("2026-11-02T11:05:00Z"),
  );
  assert.equal(closed.summary?.countedDenominations?.["200"], 1);
  assert.equal(closed.summary?.countedCardMinor, 0);
  assert.equal(closed.summary?.cardOverShortMinor, 0);
});

test("cash movements stay on the open shift of the caller branch, and voids write audit rows", async () => {
  const scope = { kind: "branch" as const, branchId: "west-bay" as const };
  const other = { kind: "branch" as const, branchId: "al-thumama" as const };
  const shift = await openShift(
    scope,
    { branchId: "west-bay", openingFloatMinor: 10000 },
    ctx,
    new Date("2026-11-03T10:00:00Z"),
  );
  const recorded = await recordCashMovement(
    scope,
    shift.id,
    { kind: "pay_in", amountMinor: 1500, reason: "Change fund" },
    ctx,
    { role: "branch_staff" },
    new Date("2026-11-03T10:05:00Z"),
  );
  assert.equal(recorded.kind, "pay_in");
  await assert.rejects(
    () =>
      recordCashMovement(
        other,
        shift.id,
        { kind: "pay_out", amountMinor: 100, reason: "Nope" },
        ctx,
        { role: "admin" },
        new Date("2026-11-03T10:06:00Z"),
      ),
    /NOT_FOUND/,
  );
  const listed = await listCashMovements(scope, shift.id);
  assert.equal(listed.length, 1);
  assert.equal("expectedCashMinor" in listed[0], false);

  const voided = await voidCashMovement(
    scope,
    shift.id,
    recorded.id,
    { reason: "Entered wrong amount" },
    adminCtx,
    { role: "admin" },
    new Date("2026-11-03T10:07:00Z"),
  );
  assert.ok(voided.voidedAt);
  const audit = await db.execute({
    sql: `SELECT action, diff FROM audit WHERE entity_id=? AND action IN ('shift.cash_movement_recorded','shift.cash_movement_voided') ORDER BY at`,
    args: [shift.id],
  });
  assert.deepEqual(
    audit.rows.map((row) => String(row.action)),
    ["shift.cash_movement_recorded", "shift.cash_movement_voided"],
  );
  assert.equal(
    JSON.parse(String(audit.rows[1].diff)).reason,
    "Entered wrong amount",
  );

  const kept = await recordCashMovement(
    scope,
    shift.id,
    { kind: "safe_drop", amountMinor: 2000, reason: "Safe" },
    adminCtx,
    { role: "admin" },
    new Date("2026-11-03T10:08:00Z"),
  );
  const closed = await closeShift(
    scope,
    shift.id,
    { countedCashMinor: 8000 },
    ctx,
    new Date("2026-11-03T11:00:00Z"),
  );
  assert.equal(closed.summary?.safeDropMinor, 2000);
  assert.equal(closed.summary?.payInMinor, 0);
  assert.equal(closed.summary?.expectedCashMinor, 8000);
  await assert.rejects(
    () =>
      recordCashMovement(
        scope,
        shift.id,
        { kind: "pay_in", amountMinor: 100, reason: "Late" },
        ctx,
        { role: "branch_staff" },
        new Date("2026-11-03T11:01:00Z"),
      ),
    /SHIFT_ALREADY_CLOSED/,
  );
  await assert.rejects(
    () =>
      voidCashMovement(
        scope,
        shift.id,
        kept.id,
        { reason: "Late void" },
        adminCtx,
        { role: "admin" },
        new Date("2026-11-03T11:02:00Z"),
      ),
    /SHIFT_ALREADY_CLOSED/,
  );
});

async function insertBoardOrder(input: {
  id: string;
  branchId: string;
  status: string;
  paymentMethod: string;
  paidAt: string | null;
  surface: "pickup" | "staff";
  totalMinor: number;
  voidedAt?: string | null;
}) {
  const now = "2026-11-04T10:00:00.000Z";
  await db.execute({
    sql: `INSERT INTO orders (
      id, branch_id, status, payment_method, paid_at, session_hash, idempotency_key, request_hash,
      snapshot, total_minor, currency, customer_name, customer_phone, car_plate, created_at, updated_at,
      order_number, print_count, order_surface, voided_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    args: [
      input.id,
      input.branchId,
      input.status,
      input.paymentMethod,
      input.paidAt,
      `session-${input.id}`,
      input.id,
      "request",
      JSON.stringify({ lines: [] }),
      input.totalMinor,
      "QAR",
      "Guest",
      "55551234",
      "Q1",
      now,
      now,
      301100001,
      0,
      input.surface,
      input.voidedAt ?? null,
    ],
  });
}

test("open-orders query covers unpaid pickup and unsettled counter orders, and ignores finished tickets", async () => {
  const pickupId = "SU-00000000-0000-4000-8000-000000000101";
  const counterId = "SU-00000000-0000-4000-8000-000000000102";
  const paidOpenId = "SU-00000000-0000-4000-8000-000000000103";
  const completedId = "SU-00000000-0000-4000-8000-000000000104";
  const cancelledId = "SU-00000000-0000-4000-8000-000000000105";
  const voidedId = "SU-00000000-0000-4000-8000-000000000106";
  const unpaidWebsiteId = "SU-00000000-0000-4000-8000-000000000107";

  await insertBoardOrder({
    id: pickupId,
    branchId: "west-bay",
    status: "preparing",
    paymentMethod: "pay_at_pickup",
    paidAt: null,
    surface: "pickup",
    totalMinor: 2500,
  });
  await insertBoardOrder({
    id: counterId,
    branchId: "west-bay",
    status: "preparing",
    paymentMethod: "counter",
    paidAt: null,
    surface: "staff",
    totalMinor: 1800,
  });
  await insertBoardOrder({
    id: paidOpenId,
    branchId: "west-bay",
    status: "ready",
    paymentMethod: "cash",
    paidAt: "2026-11-04T10:05:00.000Z",
    surface: "staff",
    totalMinor: 2200,
  });
  await insertBoardOrder({
    id: completedId,
    branchId: "west-bay",
    status: "completed",
    paymentMethod: "cash",
    paidAt: "2026-11-04T10:06:00.000Z",
    surface: "staff",
    totalMinor: 2200,
  });
  await insertBoardOrder({
    id: cancelledId,
    branchId: "west-bay",
    status: "cancelled",
    paymentMethod: "pay_at_pickup",
    paidAt: null,
    surface: "pickup",
    totalMinor: 2500,
  });
  await insertBoardOrder({
    id: voidedId,
    branchId: "west-bay",
    status: "preparing",
    paymentMethod: "counter",
    paidAt: null,
    surface: "staff",
    totalMinor: 1800,
    voidedAt: "2026-11-04T10:07:00.000Z",
  });
  await insertBoardOrder({
    id: unpaidWebsiteId,
    branchId: "west-bay",
    status: "placed",
    paymentMethod: "mock",
    paidAt: null,
    surface: "pickup",
    totalMinor: 2500,
  });

  const listed = await listOpenOrdersForBranch(db, "west-bay");
  const ids = listed.orders.map((order) => order.id);
  assert.deepEqual(ids.sort(), [pickupId, counterId, paidOpenId].sort());
  assert.equal(listed.openTotal, 3);
  assert.equal(listed.unpaidTotal, 2);
  assert.equal(listed.unpaidAmountMinor, 4300);
  assert.equal(
    listed.orders.find((order) => order.id === pickupId)?.unpaid,
    true,
  );
  assert.equal(
    listed.orders.find((order) => order.id === counterId)?.unpaid,
    true,
  );
  assert.equal(
    listed.orders.find((order) => order.id === paidOpenId)?.unpaid,
    false,
  );

  setCookie(STAFF_TOK);
  const staffOwn = await openOrdersRoute.GET(
    new Request(
      "http://localhost/api/admin/shifts/open-orders?branch=down-town",
    ),
  );
  assert.equal(staffOwn.status, 200);
  const staffDenied = await openOrdersRoute.GET(
    new Request(
      "http://localhost/api/admin/shifts/open-orders?branch=west-bay",
    ),
  );
  assert.equal(staffDenied.status, 403);

  setCookie(ADMIN_TOK);
  const adminRes = await openOrdersRoute.GET(
    new Request(
      "http://localhost/api/admin/shifts/open-orders?branch=west-bay",
    ),
  );
  assert.equal(adminRes.status, 200);
  const adminBody = (await adminRes.json()) as Record<string, unknown>;
  assert.equal(adminBody.openTotal, 3);
  assert.equal(adminBody.unpaidTotal, 2);
  assert.equal("expectedCashMinor" in adminBody, false);
});

test("Close Day records open-order counts and does not block, and today timeline hides live expected cash", async () => {
  const scope = { kind: "branch" as const, branchId: "west-bay" as const };
  const openedAt = new Date("2026-11-04T10:00:00Z");
  const shift = await openShift(
    scope,
    { branchId: "west-bay", openingFloatMinor: 10000 },
    ctx,
    openedAt,
  );

  await assert.rejects(
    () => listTodayShifts("branch_staff", scope, "west-bay", openedAt),
    /FORBIDDEN/,
  );
  const openTimeline = await listTodayShifts(
    "admin",
    scope,
    "west-bay",
    openedAt,
  );
  assert.equal(openTimeline.length, 1);
  assert.equal(openTimeline[0].status, "open");
  assert.equal(openTimeline[0].countedCashMinor, null);
  assert.equal(openTimeline[0].overShortMinor, null);
  assert.equal("expectedCashMinor" in openTimeline[0], false);

  setCookie(STAFF_TOK);
  const staffState = await shiftsRoute.GET(
    new Request("http://localhost/api/admin/shifts?branch=down-town"),
  );
  const staffBody = (await staffState.json()) as Record<string, unknown>;
  assert.equal("todayShifts" in staffBody, false);
  assert.equal("expectedCashMinor" in staffBody, false);

  const closed = await closeShift(
    scope,
    shift.id,
    { countedCashMinor: 10000 },
    ctx,
    new Date("2026-11-04T18:00:00Z"),
  );
  const closedTimeline = await listTodayShifts(
    "admin",
    scope,
    "west-bay",
    new Date("2026-11-04T18:05:00Z"),
  );
  assert.equal(closedTimeline[0].status, "closed");
  assert.equal(closedTimeline[0].countedCashMinor, 10000);
  assert.equal(
    closedTimeline[0].overShortMinor,
    closed.summary?.overShortMinor,
  );

  const day = await closeBusinessDay(
    scope,
    { branchId: "west-bay" },
    adminCtx,
    "admin",
    new Date("2026-11-04T18:10:00Z"),
  );
  assert.equal(day.summary.openOrderCount, 3);
  assert.equal(day.summary.unpaidOrderCount, 2);
  const audit = await db.execute({
    sql: `SELECT diff FROM audit WHERE action='business_day.closed' AND entity_id=?`,
    args: [day.id],
  });
  const diff = JSON.parse(String(audit.rows[0].diff)) as {
    openOrderCount: number;
    unpaidOrderCount: number;
  };
  assert.equal(diff.openOrderCount, 3);
  assert.equal(diff.unpaidOrderCount, 2);
});

test("live summary is admin-only and writes nothing", async () => {
  const scope = { kind: "branch" as const, branchId: "al-khor" as const };
  const openedAt = new Date("2026-11-05T10:00:00Z");
  const shift = await openShift(
    scope,
    { branchId: "al-khor", openingFloatMinor: 5000 },
    ctx,
    openedAt,
  );
  await assert.rejects(
    () => getXReport("branch_staff", scope, "al-khor", openedAt),
    /FORBIDDEN/,
  );

  const beforeAudit = Number(
    (await db.execute({ sql: "SELECT COUNT(*) AS n FROM audit" })).rows[0].n,
  );
  const beforeStatus = String(
    (
      await db.execute({
        sql: "SELECT status FROM cashier_shifts WHERE id=?",
        args: [shift.id],
      })
    ).rows[0].status,
  );

  const report = await getXReport(
    "admin",
    scope,
    "al-khor",
    new Date("2026-11-05T12:00:00Z"),
  );
  assert.equal(report.liveShift?.id, shift.id);
  assert.equal(report.liveShift?.summary?.countedCashMinor, null);
  assert.equal(report.liveShift?.summary?.overShortMinor, null);
  assert.equal(report.daySummary.shiftCount, 1);

  const afterAudit = Number(
    (await db.execute({ sql: "SELECT COUNT(*) AS n FROM audit" })).rows[0].n,
  );
  const afterStatus = String(
    (
      await db.execute({
        sql: "SELECT status FROM cashier_shifts WHERE id=?",
        args: [shift.id],
      })
    ).rows[0].status,
  );
  assert.equal(afterAudit, beforeAudit);
  assert.equal(afterStatus, beforeStatus);
  assert.equal(afterStatus, "open");

  setCookie(STAFF_TOK);
  const staffRes = await xReportRoute.GET(
    new Request("http://localhost/api/admin/shifts/x-report?branch=down-town"),
  );
  assert.equal(staffRes.status, 403);
  setCookie(ADMIN_TOK);
  const adminRes = await xReportRoute.GET(
    new Request("http://localhost/api/admin/shifts/x-report?branch=al-khor"),
  );
  assert.equal(adminRes.status, 200);

  await closeShift(
    scope,
    shift.id,
    { countedCashMinor: 5000 },
    ctx,
    new Date("2026-11-05T18:00:00Z"),
  );
});

test("closed-days list is admin-only", async () => {
  await assert.rejects(
    () => listClosedBusinessDays("branch_staff", "west-bay"),
    /FORBIDDEN/,
  );
  const days = await listClosedBusinessDays("admin", "west-bay");
  assert.ok(days.length >= 1);
  assert.equal(days[0].branchId, "west-bay");
  setCookie(ADMIN_TOK);
  const adminRes = await shiftsRoute.GET(
    new Request("http://localhost/api/admin/shifts?branch=west-bay"),
  );
  const body = (await adminRes.json()) as { dayHistory?: unknown[] };
  assert.ok(Array.isArray(body.dayHistory));
  setCookie(STAFF_TOK);
  const staffRes = await shiftsRoute.GET(
    new Request("http://localhost/api/admin/shifts?branch=down-town"),
  );
  const staffBody = (await staffRes.json()) as Record<string, unknown>;
  assert.equal("dayHistory" in staffBody, false);
});

test("close day stores the default variance threshold", async () => {
  const scope = { kind: "branch" as const, branchId: "al-khor" as const };
  const day = await closeBusinessDay(
    scope,
    { branchId: "al-khor" },
    adminCtx,
    "admin",
    new Date("2026-11-05T18:30:00Z"),
  );
  assert.equal(day.summary.varianceAlertMinor, 2000);
  const stored = await getClosedBusinessDay("admin", day.id);
  assert.equal(stored.summary.varianceAlertMinor, 2000);
});

test("staff cannot access closed shift history, closed shift report, or dashboard money figures", async () => {
  await assert.rejects(
    () => listClosedShifts("branch_staff", "down-town"),
    /FORBIDDEN/,
  );
  await assert.rejects(
    () =>
      getClosedShift("branch_staff", "SH-00000000-0000-0000-0000-000000000000"),
    /FORBIDDEN/,
  );
  await assert.rejects(
    () =>
      getClosedBusinessDay(
        "branch_staff",
        "BD-00000000-0000-0000-0000-000000000000",
      ),
    /FORBIDDEN/,
  );

  setCookie(STAFF_TOK);
  const staffRes = await opsRoute.GET(
    new Request("http://localhost/api/admin/operations?period=today"),
  );
  assert.equal(staffRes.status, 200);
  const staffBody = (await staffRes.json()) as Record<string, unknown>;
  assert.ok(staffBody.counts);
  assert.equal("metrics" in staffBody, false);
  assert.equal("series" in staffBody, false);
  assert.equal("branches" in staffBody, false);

  setCookie(ADMIN_TOK);
  const adminRes = await opsRoute.GET(
    new Request("http://localhost/api/admin/operations?period=today"),
  );
  assert.equal(adminRes.status, 200);
  const adminBody = (await adminRes.json()) as Record<string, unknown>;
  assert.ok(adminBody.metrics);
  assert.ok(Array.isArray(adminBody.series));
});

test("branch staff needs supervisor approval for pay_out, safe_drop, and void with reason; cashier attribution logged", async () => {
  const scope = dtScope;
  const shift = await openShift(
    scope,
    { branchId: "down-town", openingFloatMinor: 15000 },
    ctx,
    new Date("2026-11-06T08:00:00Z"),
  );
  await setSupervisorPin("down-town", "2468", adminCtx);
  await db.execute({
    sql: "UPDATE staff_sessions SET active_cashier=? WHERE token_hash=?",
    args: ["PinCashier", createHash("sha256").update(STAFF_TOK).digest("hex")],
  });
  setCookie(STAFF_TOK);

  const payInRes = await cashMovementsRoute.POST(
    new Request(
      "http://localhost/api/admin/shifts/" + shift.id + "/cash-movements",
      {
        method: "POST",
        headers: {
          host: "localhost",
          Origin: "http://localhost",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          kind: "pay_in",
          amountMinor: 500,
          reason: "Small change",
        }),
      },
    ),
    { params: Promise.resolve({ id: shift.id }) },
  );
  assert.equal(payInRes.status, 201);
  const payIn = (await payInRes.json()) as { id: string; createdBy: string };
  assert.equal(payIn.createdBy, "PinCashier");

  const noPinPayOut = await cashMovementsRoute.POST(
    new Request(
      "http://localhost/api/admin/shifts/" + shift.id + "/cash-movements",
      {
        method: "POST",
        headers: {
          host: "localhost",
          Origin: "http://localhost",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          kind: "pay_out",
          amountMinor: 400,
          reason: "Milk",
        }),
      },
    ),
    { params: Promise.resolve({ id: shift.id }) },
  );
  assert.equal(noPinPayOut.status, 403);
  assert.equal(
    ((await noPinPayOut.json()) as { code: string }).code,
    "APPROVAL_REQUIRED",
  );

  const noPinSafeDrop = await cashMovementsRoute.POST(
    new Request(
      "http://localhost/api/admin/shifts/" + shift.id + "/cash-movements",
      {
        method: "POST",
        headers: {
          host: "localhost",
          Origin: "http://localhost",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          kind: "safe_drop",
          amountMinor: 1000,
          reason: "Drop",
        }),
      },
    ),
    { params: Promise.resolve({ id: shift.id }) },
  );
  assert.equal(noPinSafeDrop.status, 403);

  const tok1 = await verifySupervisorPin({
    branchId: "down-town",
    pin: "2468",
    action: "cash_movement",
    ctx: { actor: "shift-staff", ip: "127.0.0.1", userAgent: "test" },
    ip: "127.0.0.1",
  });
  const okPayOut = await cashMovementsRoute.POST(
    new Request(
      "http://localhost/api/admin/shifts/" + shift.id + "/cash-movements",
      {
        method: "POST",
        headers: {
          host: "localhost",
          Origin: "http://localhost",
          "content-type": "application/json",
          "x-supervisor-approval": tok1.token,
        },
        body: JSON.stringify({
          kind: "pay_out",
          amountMinor: 400,
          reason: "Milk",
        }),
      },
    ),
    { params: Promise.resolve({ id: shift.id }) },
  );
  assert.equal(okPayOut.status, 201);
  const payOut = (await okPayOut.json()) as { id: string; createdBy: string };
  assert.equal(payOut.createdBy, "PinCashier");

  // Reusing single-use token must fail.
  const reused = await cashMovementsRoute.POST(
    new Request(
      "http://localhost/api/admin/shifts/" + shift.id + "/cash-movements",
      {
        method: "POST",
        headers: {
          host: "localhost",
          Origin: "http://localhost",
          "content-type": "application/json",
          "x-supervisor-approval": tok1.token,
        },
        body: JSON.stringify({
          kind: "safe_drop",
          amountMinor: 1000,
          reason: "Drop again",
        }),
      },
    ),
    { params: Promise.resolve({ id: shift.id }) },
  );
  assert.equal(reused.status, 403);
  assert.equal(
    ((await reused.json()) as { code: string }).code,
    "APPROVAL_INVALID",
  );

  // Blank void reason returns 400.
  const blankVoid = await voidCashMovementRoute.POST(
    new Request(
      "http://localhost/api/admin/shifts/" +
        shift.id +
        "/cash-movements/" +
        payOut.id +
        "/void",
      {
        method: "POST",
        headers: {
          host: "localhost",
          Origin: "http://localhost",
          "content-type": "application/json",
        },
        body: JSON.stringify({ reason: "   " }),
      },
    ),
    { params: Promise.resolve({ id: shift.id, movementId: payOut.id }) },
  );
  assert.equal(blankVoid.status, 400);

  // Missing approval token on void returns 403.
  const noPinVoid = await voidCashMovementRoute.POST(
    new Request(
      "http://localhost/api/admin/shifts/" +
        shift.id +
        "/cash-movements/" +
        payOut.id +
        "/void",
      {
        method: "POST",
        headers: {
          host: "localhost",
          Origin: "http://localhost",
          "content-type": "application/json",
        },
        body: JSON.stringify({ reason: "Duplicate entry" }),
      },
    ),
    { params: Promise.resolve({ id: shift.id, movementId: payOut.id }) },
  );
  assert.equal(noPinVoid.status, 403);

  const tok2 = await verifySupervisorPin({
    branchId: "down-town",
    pin: "2468",
    action: "cash_movement",
    ctx: { actor: "shift-staff", ip: "127.0.0.1", userAgent: "test" },
    ip: "127.0.0.1",
  });
  const okVoid = await voidCashMovementRoute.POST(
    new Request(
      "http://localhost/api/admin/shifts/" +
        shift.id +
        "/cash-movements/" +
        payOut.id +
        "/void",
      {
        method: "POST",
        headers: {
          host: "localhost",
          Origin: "http://localhost",
          "content-type": "application/json",
          "x-supervisor-approval": tok2.token,
        },
        body: JSON.stringify({ reason: "Duplicate entry" }),
      },
    ),
    { params: Promise.resolve({ id: shift.id, movementId: payOut.id }) },
  );
  assert.equal(okVoid.status, 200);
  const voided = (await okVoid.json()) as { voidedBy: string };
  assert.equal(voided.voidedBy, "PinCashier");

  await closeShift(
    scope,
    shift.id,
    { countedCashMinor: 15500 },
    ctx,
    new Date("2026-11-06T12:00:00Z"),
  );
  await db.execute({
    sql: "UPDATE staff_sessions SET active_cashier=NULL WHERE token_hash=?",
    args: [createHash("sha256").update(STAFF_TOK).digest("hex")],
  });
});

test("getXReport ignores stale prior-day open shift and uses the default variance threshold", async () => {
  const scope = { kind: "branch" as const, branchId: "west-bay" as const };
  const stale = await openShift(
    scope,
    { branchId: "west-bay", openingFloatMinor: 12000 },
    ctx,
    new Date("2026-11-10T08:00:00Z"),
  );
  const report = await getXReport(
    "admin",
    scope,
    "west-bay",
    new Date("2026-11-11T08:00:00Z"),
  );
  assert.equal(report.liveShift, null);
  assert.equal(report.priorOpenShift?.id, stale.id);
  assert.equal(report.priorOpenShift?.businessDate, "2026-11-10");
  assert.equal(report.daySummary.shiftCount, 0);
  assert.equal(report.daySummary.varianceAlertMinor, 2000);
  await closeShift(
    scope,
    stale.id,
    { countedCashMinor: 12000 },
    ctx,
    new Date("2026-11-10T18:00:00Z"),
  );
});

async function seedPaidOrderWithTenders(input: {
  branchId: "al-khor" | "west-bay" | "down-town";
  totalMinor: number;
  paidAt: string;
  paymentMethod: "cash" | "split";
  tenders: Array<{ kind: "cash" | "card"; amountMinor: number }>;
  plate: string;
}) {
  const id = `SU-${randomUUID()}`;
  await db.execute({
    sql: `INSERT INTO orders (id,branch_id,status,payment_method,paid_at,session_hash,idempotency_key,request_hash,snapshot,total_minor,currency,customer_name,customer_phone,car_plate,created_at,updated_at,order_number,print_count,order_surface)
      VALUES (?,?,'completed',?,?,?,?,'req','{"lines":[]}',?,'QAR','Guest','55551234',?,?,?,301100009,0,'staff')`,
    args: [
      id,
      input.branchId,
      input.paymentMethod,
      input.paidAt,
      `sess-${id}`,
      id,
      input.totalMinor,
      input.plate,
      input.paidAt,
      input.paidAt,
    ],
  });
  for (const t of input.tenders) {
    await db.execute({
      sql: `INSERT INTO order_tenders (id,order_id,kind,amount_minor,created_at) VALUES (?,?,?,?,?)`,
      args: [randomUUID(), id, t.kind, t.amountMinor, input.paidAt],
    });
  }
  return id;
}

async function seedSettledCashBack(
  orderId: string,
  amountMinor: number,
  settledAt: string,
) {
  const editId = randomUUID();
  await db.execute({
    sql: `INSERT INTO order_edits (id,order_id,kind,line_id,payload,reason_code,note,actor,before_total_minor,after_total_minor,created_at)
      VALUES (?,?,'qty','L0','{}','customer_request',NULL,'admin',10000,6000,?)`,
    args: [editId, orderId, settledAt],
  });
  await db.execute({
    sql: `INSERT INTO order_adjustments (id,order_id,edit_id,amount_minor,created_at,settled_at)
      VALUES (?,?,?,?,?,?)`,
    args: [randomUUID(), orderId, editId, amountMinor, settledAt, settledAt],
  });
}

test("same-shift and cross-shift cash-back plus refund/void never double-subtract drawer cash", async () => {
  const scope = { kind: "branch" as const, branchId: "al-khor" as const };
  const branch = "al-khor" as const;

  // Case A: Same-shift cash-back (40) + refund in Shift A => net drawer delta = 0.
  const sA = await openShift(
    scope,
    { branchId: branch, openingFloatMinor: 10000 },
    adminCtx,
    new Date("2026-11-20T06:00:00Z"),
  );
  const oSameRefund = await seedPaidOrderWithTenders({
    branchId: branch,
    totalMinor: 10000,
    paidAt: "2026-11-20T06:10:00Z",
    paymentMethod: "cash",
    tenders: [{ kind: "cash", amountMinor: 10000 }],
    plate: "SR1",
  });
  await seedSettledCashBack(oSameRefund, 4000, "2026-11-20T06:20:00Z");
  await transitionOrder(
    scope,
    oSameRefund,
    {
      expected: "completed",
      to: "refunded",
      reason: "customer_request",
      refundHandled: true,
    },
    adminCtx,
    new Date("2026-11-20T06:30:00Z"),
    "admin",
  );

  // Same-shift cash-back (30) + void in Shift A => net drawer delta = 0.
  const oSameVoid = await seedPaidOrderWithTenders({
    branchId: branch,
    totalMinor: 9000,
    paidAt: "2026-11-20T06:40:00Z",
    paymentMethod: "cash",
    tenders: [{ kind: "cash", amountMinor: 9000 }],
    plate: "SV1",
  });
  await seedSettledCashBack(oSameVoid, 3000, "2026-11-20T06:50:00Z");
  await voidOrder(
    scope,
    oSameVoid,
    { reason: "staff_error", refundHandled: true },
    adminCtx,
    "admin",
  );
  await db.execute({
    sql: "UPDATE orders SET voided_at=? WHERE id=?",
    args: ["2026-11-20T07:00:00.000Z", oSameVoid],
  });

  const closedA = await closeShift(
    scope,
    sA.id,
    { countedCashMinor: 10000 },
    adminCtx,
    new Date("2026-11-20T08:00:00Z"),
  );
  assert.equal(closedA.summary!.cashMinor, 0);
  assert.equal(closedA.summary!.cashBackRefundMinor, 0);
  assert.equal(closedA.summary!.crossShiftCashRefundMinor, 0);
  assert.equal(closedA.summary!.expectedCashMinor, 10000);

  // Case B: Cross-shift cash-back in Shift 1 (40), refund in Shift 2 => S1 +60, S2 -60, total 0.
  const s1 = await openShift(
    scope,
    { branchId: branch, openingFloatMinor: 10000 },
    adminCtx,
    new Date("2026-11-21T06:00:00Z"),
  );
  const oCross = await seedPaidOrderWithTenders({
    branchId: branch,
    totalMinor: 10000,
    paidAt: "2026-11-21T06:10:00Z",
    paymentMethod: "cash",
    tenders: [{ kind: "cash", amountMinor: 10000 }],
    plate: "CR1",
  });
  await seedSettledCashBack(oCross, 4000, "2026-11-21T06:20:00Z");

  // Case C: Split payment (60 cash + 40 card), cash-back 50 in Shift 1, refund in Shift 2 => S1 +10, S2 -10.
  const oSplit = await seedPaidOrderWithTenders({
    branchId: branch,
    totalMinor: 10000,
    paidAt: "2026-11-21T06:30:00Z",
    paymentMethod: "split",
    tenders: [
      { kind: "cash", amountMinor: 6000 },
      { kind: "card", amountMinor: 4000 },
    ],
    plate: "SP1",
  });
  await seedSettledCashBack(oSplit, 5000, "2026-11-21T06:40:00Z");

  // Case D: Paid in Shift 1 (100), cash-back 40 & refund both in Shift 2 => S1 +100, S2 -100.
  const oLaterBoth = await seedPaidOrderWithTenders({
    branchId: branch,
    totalMinor: 10000,
    paidAt: "2026-11-21T06:50:00Z",
    paymentMethod: "cash",
    tenders: [{ kind: "cash", amountMinor: 10000 }],
    plate: "LB1",
  });

  // Case E: Three-shift sequence: paid S1 (100), cash-back S2 (40), refund S3 (60).
  const oThree = await seedPaidOrderWithTenders({
    branchId: branch,
    totalMinor: 10000,
    paidAt: "2026-11-21T07:00:00Z",
    paymentMethod: "cash",
    tenders: [{ kind: "cash", amountMinor: 10000 }],
    plate: "TH1",
  });

  const c1 = await closeShift(
    scope,
    s1.id,
    { countedCashMinor: 37000 },
    adminCtx,
    new Date("2026-11-21T08:00:00Z"),
  );
  const d1 = c1.summary!.expectedCashMinor - 10000;
  // +100 (oCross) - 40 + 60 (oSplit cash) - 50 + 100 (oLaterBoth) + 100 (oThree) = +270.
  assert.equal(d1, 27000);

  const s2 = await openShift(
    scope,
    { branchId: branch, openingFloatMinor: 20000 },
    adminCtx,
    new Date("2026-11-21T09:00:00Z"),
  );
  await transitionOrder(
    scope,
    oCross,
    {
      expected: "completed",
      to: "refunded",
      reason: "customer_request",
      refundHandled: true,
    },
    adminCtx,
    new Date("2026-11-21T09:10:00Z"),
    "admin",
  );
  await transitionOrder(
    scope,
    oSplit,
    {
      expected: "completed",
      to: "refunded",
      reason: "customer_request",
      refundHandled: true,
    },
    adminCtx,
    new Date("2026-11-21T09:20:00Z"),
    "admin",
  );
  await seedSettledCashBack(oLaterBoth, 4000, "2026-11-21T09:30:00Z");
  await transitionOrder(
    scope,
    oLaterBoth,
    {
      expected: "completed",
      to: "refunded",
      reason: "customer_request",
      refundHandled: true,
    },
    adminCtx,
    new Date("2026-11-21T09:40:00Z"),
    "admin",
  );
  await seedSettledCashBack(oThree, 4000, "2026-11-21T09:50:00Z");

  const c2 = await closeShift(
    scope,
    s2.id,
    { countedCashMinor: 0 },
    adminCtx,
    new Date("2026-11-21T10:00:00Z"),
  );
  const d2 = c2.summary!.expectedCashMinor - 20000;
  // oCross: -60, oSplit: -10, oLaterBoth: -100, oThree: -40 => -210.
  assert.equal(c2.summary!.crossShiftCashRefundMinor, 17000);
  assert.equal(c2.summary!.cashBackRefundMinor, 4000);
  assert.equal(d2, -21000);

  const s3 = await openShift(
    scope,
    { branchId: branch, openingFloatMinor: 20000 },
    adminCtx,
    new Date("2026-11-21T11:00:00Z"),
  );
  await transitionOrder(
    scope,
    oThree,
    {
      expected: "completed",
      to: "refunded",
      reason: "customer_request",
      refundHandled: true,
    },
    adminCtx,
    new Date("2026-11-21T11:10:00Z"),
    "admin",
  );
  const c3 = await closeShift(
    scope,
    s3.id,
    { countedCashMinor: 14000 },
    adminCtx,
    new Date("2026-11-21T12:00:00Z"),
  );
  const d3 = c3.summary!.expectedCashMinor - 20000;
  assert.equal(c3.summary!.crossShiftCashRefundMinor, 6000);
  assert.equal(d3, -6000);
  // Global drawer invariant across all three shifts = 0.
  assert.equal(d1 + d2 + d3, 0);
});

test("orders.refunded_at keeps shift refund attribution immutable when updated_at changes later", async () => {
  const scope = { kind: "branch" as const, branchId: "al-khor" as const };
  const orderId = await seedPaidOrderWithTenders({
    branchId: "al-khor",
    totalMinor: 7500,
    paidAt: "2026-11-22T07:00:00Z",
    paymentMethod: "cash",
    tenders: [{ kind: "cash", amountMinor: 7500 }],
    plate: "RF1",
  });
  const s1 = await openShift(
    scope,
    { branchId: "al-khor", openingFloatMinor: 10000 },
    adminCtx,
    new Date("2026-11-22T08:00:00Z"),
  );
  const refundAt = new Date("2026-11-22T08:30:00Z");
  await transitionOrder(
    scope,
    orderId,
    {
      expected: "completed",
      to: "refunded",
      reason: "customer_request",
      refundHandled: true,
    },
    adminCtx,
    refundAt,
    "admin",
  );

  const stored = (
    await db.execute({
      sql: "SELECT refunded_at FROM orders WHERE id=?",
      args: [orderId],
    })
  ).rows[0];
  assert.equal(String(stored.refunded_at), refundAt.toISOString());

  // Simulate a later unrelated update moving updated_at into Shift 2.
  await db.execute({
    sql: "UPDATE orders SET updated_at=? WHERE id=?",
    args: ["2026-11-22T12:30:00.000Z", orderId],
  });

  const c1 = await closeShift(
    scope,
    s1.id,
    { countedCashMinor: 2500 },
    adminCtx,
    new Date("2026-11-22T10:00:00Z"),
  );
  assert.equal(c1.summary!.crossShiftCashRefundMinor, 7500);
  assert.equal(c1.summary!.refundCount, 1);

  const s2 = await openShift(
    scope,
    { branchId: "al-khor", openingFloatMinor: 10000 },
    adminCtx,
    new Date("2026-11-22T11:00:00Z"),
  );
  const c2 = await closeShift(
    scope,
    s2.id,
    { countedCashMinor: 10000 },
    adminCtx,
    new Date("2026-11-22T14:00:00Z"),
  );
  assert.equal(c2.summary!.crossShiftCashRefundMinor, 0);
  assert.equal(c2.summary!.refundCount, 0);
});

test("supervisor approval tokens are not burned when conditional writes fail with 409", async () => {
  const scope = { kind: "branch" as const, branchId: "down-town" as const };
  const shift = await openShift(
    scope,
    { branchId: "down-town", openingFloatMinor: 10000 },
    ctx,
    new Date("2026-11-23T08:00:00Z"),
  );
  const mv = await recordCashMovement(
    scope,
    shift.id,
    { kind: "pay_in", amountMinor: 2000, reason: "Change" },
    ctx,
    { role: "branch_staff" },
    new Date("2026-11-23T08:10:00Z"),
  );

  const shiftTok = await verifySupervisorPin({
    branchId: "down-town",
    pin: "2468",
    action: "cash_movement",
    ctx: { actor: "shift-staff", ip: "127.0.0.1", userAgent: "test" },
    ip: "127.0.0.1",
  });
  // Missing movement (404) must not burn a valid cash_movement approval token.
  await assert.rejects(
    voidCashMovement(
      scope,
      shift.id,
      "CM-missing",
      { reason: "Wrong id" },
      ctx,
      {
        role: "branch_staff",
        approvalToken: shiftTok.token,
        approvalActor: "shift-staff",
      },
      new Date("2026-11-23T08:20:00Z"),
    ),
    (err: unknown) =>
      err instanceof Error &&
      "status" in err &&
      (err as { status: number }).status === 404,
  );
  // Same token still works for the real void.
  const voided = await voidCashMovement(
    scope,
    shift.id,
    mv.id,
    { reason: "Entered twice" },
    ctx,
    {
      role: "branch_staff",
      approvalToken: shiftTok.token,
      approvalActor: "shift-staff",
    },
    new Date("2026-11-23T08:25:00Z"),
  );
  assert.ok(voided.voidedAt);
  await closeShift(
    scope,
    shift.id,
    { countedCashMinor: 10000 },
    ctx,
    new Date("2026-11-23T09:00:00Z"),
  );

  // Closed shift (409) must not burn a valid cash_movement approval token.
  const closedTok = await verifySupervisorPin({
    branchId: "down-town",
    pin: "2468",
    action: "cash_movement",
    ctx: { actor: "shift-staff", ip: "127.0.0.1", userAgent: "test" },
    ip: "127.0.0.1",
  });
  await assert.rejects(
    recordCashMovement(
      scope,
      shift.id,
      { kind: "pay_out", amountMinor: 500, reason: "Late" },
      ctx,
      {
        role: "branch_staff",
        approvalToken: closedTok.token,
        approvalActor: "shift-staff",
      },
      new Date("2026-11-23T09:01:00Z"),
    ),
    (err: unknown) =>
      err instanceof Error &&
      "status" in err &&
      (err as { status: number }).status === 409,
  );
  const shift2 = await openShift(
    scope,
    { branchId: "down-town", openingFloatMinor: 10000 },
    ctx,
    new Date("2026-11-23T09:02:00Z"),
  );
  const paidOut = await recordCashMovement(
    scope,
    shift2.id,
    { kind: "pay_out", amountMinor: 500, reason: "Supplies" },
    ctx,
    {
      role: "branch_staff",
      approvalToken: closedTok.token,
      approvalActor: "shift-staff",
    },
    new Date("2026-11-23T09:03:00Z"),
  );
  assert.equal(paidOut.amountMinor, 500);
  await closeShift(
    scope,
    shift2.id,
    { countedCashMinor: 9500 },
    ctx,
    new Date("2026-11-23T09:04:00Z"),
  );

  // Conditional write 409 STALE_STATUS on transitionOrder must not burn a valid refund approval token.
  const orderId = await seedPaidOrderWithTenders({
    branchId: "down-town",
    totalMinor: 5000,
    paidAt: "2026-11-23T09:05:00Z",
    paymentMethod: "cash",
    tenders: [{ kind: "cash", amountMinor: 5000 }],
    plate: "AP1",
  });
  await db.execute({
    sql: "UPDATE orders SET status='ready' WHERE id=?",
    args: [orderId],
  });
  const refundTok = await verifySupervisorPin({
    branchId: "down-town",
    pin: "2468",
    action: "refund",
    orderId,
    ctx: { actor: "shift-staff", ip: "127.0.0.1", userAgent: "test" },
    ip: "127.0.0.1",
  });
  await assert.rejects(
    transitionOrder(
      scope,
      orderId,
      {
        expected: "completed",
        to: "refunded",
        reason: "customer_request",
        refundHandled: true,
      },
      ctx,
      new Date("2026-11-23T09:10:00Z"),
      "branch_staff",
      refundTok.token,
      undefined,
      "shift-staff",
    ),
    (err: unknown) =>
      err instanceof Error &&
      "status" in err &&
      (err as { status: number }).status === 409,
  );
  await db.execute({
    sql: "UPDATE orders SET status='completed' WHERE id=?",
    args: [orderId],
  });
  await transitionOrder(
    scope,
    orderId,
    {
      expected: "completed",
      to: "refunded",
      reason: "customer_request",
      refundHandled: true,
    },
    ctx,
    new Date("2026-11-23T09:15:00Z"),
    "branch_staff",
    refundTok.token,
    undefined,
    "shift-staff",
  );
  // Now the token IS consumed, so reusing it must fail with 403.
  await assert.rejects(
    transitionOrder(
      scope,
      orderId,
      {
        expected: "completed",
        to: "refunded",
        reason: "customer_request",
        refundHandled: true,
      },
      ctx,
      new Date("2026-11-23T09:20:00Z"),
      "branch_staff",
      refundTok.token,
      undefined,
      "shift-staff",
    ),
    (err: unknown) =>
      err instanceof Error &&
      "status" in err &&
      (err as { status: number }).status === 403,
  );
});
