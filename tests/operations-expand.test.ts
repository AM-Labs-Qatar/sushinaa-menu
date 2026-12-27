import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { operationsQuery } from "../src/ordering/operations-contracts";
import {
  filterMenuPerformance,
  ledgerCsv,
  sharePercent,
  sortMenuPerformance,
  splitPaidTenders,
} from "../src/ordering/operations-expand-helpers";
import { prepareTestDb } from "./helpers/test-db";

let db: (typeof import("../src/cms/db"))["db"];
let expand: typeof import("../src/ordering/operations-expand");
let dir: string;
const now = new Date("2026-11-05T18:00:00+03:00");
const all = { kind: "all" as const };
const town = { kind: "branch" as const, branchId: "down-town" as const };
const id = (n: number) =>
  `SU-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (time: string, day = "2026-11-05") =>
  new Date(`${day}T${time}:00+03:00`).toISOString();
const burger = {
  dishId: "sushinaa-burger",
  name: "Burger",
  nameAr: "برجر",
  quantity: 2,
  unitMinor: 2500,
  totalMinor: 5000,
  selection: {},
  note: "",
};
const calamari = {
  dishId: "crispy-calamari",
  name: "Calamari",
  nameAr: "كاليماري",
  quantity: 1,
  unitMinor: 4000,
  totalMinor: 4000,
  selection: {},
  note: "",
};

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sn-expand-"));
  process.env.CMS_DATABASE_URL = `file:${dir}/menu.db`;
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "";
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  ({ db } = await import("../src/cms/db"));
  const repo = await import("../src/ordering/checkout/repository");
  await repo.initOrders();
  const cms = await import("../src/cms/repository");
  await cms.seedMenu(
    JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
  );
  expand = await import("../src/ordering/operations-expand");

  async function order(
    n: number,
    branch: string,
    status: string,
    paid: boolean,
    total: number,
    created: string,
    lines: unknown[],
    extra: {
      surface?: string;
      method?: string;
      coupon?: number;
      voided?: boolean;
    } = {},
  ) {
    const snapshot = extra.coupon
      ? {
          lines,
          coupon: {
            code: "SAVE10",
            kind: "amount",
            value: extra.coupon,
            discountMinor: extra.coupon,
          },
        }
      : { lines };
    await db.execute({
      sql: `INSERT INTO orders(id,branch_id,status,payment_method,paid_at,session_hash,idempotency_key,request_hash,snapshot,total_minor,currency,customer_name,customer_phone,car_plate,created_at,updated_at,order_number,print_count,order_surface,voided_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      args: [
        id(n),
        branch,
        status,
        extra.method ?? (paid ? "mock" : "pay_at_pickup"),
        paid ? created : null,
        "session",
        String(n),
        "request",
        JSON.stringify(snapshot),
        total,
        "QAR",
        `Guest ${n}`,
        "55551234",
        `Q${n}23`,
        created,
        created,
        101100000 + n,
        0,
        extra.surface ?? "pickup",
        extra.voided ? created : null,
      ],
    });
  }

  await order(1, "down-town", "completed", true, 4500, at("12:00"), [burger], {
    coupon: 500,
  });
  await order(
    2,
    "down-town",
    "completed",
    true,
    4000,
    at("13:00"),
    [calamari],
    { surface: "staff", method: "cash" },
  );
  await order(
    3,
    "al-thumama",
    "completed",
    true,
    6000,
    at("14:00"),
    [{ ...burger, quantity: 1, totalMinor: 2500 }],
    { surface: "staff", method: "card" },
  );
  await order(4, "down-town", "cancelled", true, 2500, at("15:00"), [
    { ...burger, quantity: 1, totalMinor: 2500 },
  ]);
  await order(5, "west-bay", "completed", true, 3000, at("16:00"), [calamari], {
    voided: true,
    method: "sadad",
  });
  await order(
    6,
    "down-town",
    "completed",
    true,
    7000,
    at("12:00", "2026-11-04"),
    [{ ...burger, quantity: 1, totalMinor: 2500 }],
  );
  await db.execute({
    sql: "INSERT INTO order_tenders(id,order_id,kind,amount_minor,created_at) VALUES (?,?,?,?,?)",
    args: ["t-2", id(2), "cash", 4000, at("13:20")],
  });
  await db.execute({
    sql: "INSERT INTO order_tenders(id,order_id,kind,amount_minor,created_at) VALUES (?,?,?,?,?)",
    args: ["t-3", id(3), "card", 6000, at("14:30")],
  });
  for (const [n, history] of [
    [
      1,
      [
        ["12:02", "accepted"],
        ["12:12", "ready"],
        ["12:16", "completed"],
      ],
    ],
    [
      2,
      [
        ["13:04", "preparing"],
        ["13:24", "ready"],
        ["13:40", "completed"],
      ],
    ],
    [
      3,
      [
        ["14:03", "preparing"],
        ["14:33", "ready"],
        ["14:50", "completed"],
      ],
    ],
  ] as const) {
    for (const [time, to] of history) {
      await db.execute({
        sql: "INSERT INTO audit(at,action,entity_type,entity_id,diff) VALUES (?,'order.status','order',?,?)",
        args: [
          at(time),
          id(n),
          JSON.stringify({ status: { from: "placed", to } }),
        ],
      });
    }
  }
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test("share, sort, filter and tender helpers keep observable dashboard figures", () => {
  assert.equal(sharePercent(2500, 10000), 25);
  assert.equal(sharePercent(1, 3), 33.3);
  assert.equal(sharePercent(10, 0), 0);
  const rows = [
    {
      dishId: "b",
      name: "B",
      nameAr: "ب",
      categoryId: "Starters",
      categoryName: "Starters",
      categoryNameAr: "مقبلات",
      quantity: 1,
      revenueMinor: 4000,
      sharePct: 40,
    },
    {
      dishId: "a",
      name: "A",
      nameAr: "ا",
      categoryId: "New",
      categoryName: "New",
      categoryNameAr: "جديد",
      quantity: 4,
      revenueMinor: 2000,
      sharePct: 20,
    },
    {
      dishId: "c",
      name: "C",
      nameAr: "ج",
      categoryId: "New",
      categoryName: "New",
      categoryNameAr: "جديد",
      quantity: 0,
      revenueMinor: 0,
      sharePct: 0,
    },
  ];
  assert.deepEqual(
    sortMenuPerformance(rows, "quantity").map((row) => row.dishId),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    sortMenuPerformance(rows, "revenue").map((row) => row.dishId),
    ["b", "a", "c"],
  );
  assert.deepEqual(
    filterMenuPerformance(rows, { zeroSale: false }).map((row) => row.dishId),
    ["b", "a"],
  );
  assert.deepEqual(
    filterMenuPerformance(rows, { category: "New", zeroSale: true }).map(
      (row) => row.dishId,
    ),
    ["a", "c"],
  );
  assert.deepEqual(
    splitPaidTenders("split", at("12:00"), 5000, [
      { kind: "cash", amountMinor: 2000 },
      { kind: "card", amountMinor: 3000 },
    ]),
    { cashMinor: 2000, cardSadadMinor: 3000 },
  );
  assert.deepEqual(splitPaidTenders("sadad", at("12:00"), 4500, []), {
    cashMinor: 0,
    cardSadadMinor: 4500,
  });
  assert.deepEqual(splitPaidTenders("cash", at("12:00"), 4000, []), {
    cashMinor: 4000,
    cardSadadMinor: 0,
  });
});

test("ledger CSV is UTF-8 with a BOM, sentence-case headers, and no middots", () => {
  const csv = ledgerCsv(
    [
      {
        key: "2026-11-05",
        orders: 3,
        grossSalesMinor: 15000,
        couponDiscountsMinor: 500,
        voidsRefundsMinor: 2500,
        netSalesMinor: 14500,
      },
    ],
    false,
  );
  assert.equal(csv.startsWith("\uFEFF"), true);
  assert.match(csv, /"Period","Orders","Gross sales QAR"/);
  assert.equal(csv.includes("·"), false);
  assert.match(csv, /"2026-11-05","3","150.00","5.00","25.00","145.00"/);
  const hourly = ledgerCsv(
    [
      {
        key: "12",
        orders: 1,
        grossSalesMinor: 100,
        couponDiscountsMinor: 0,
        voidsRefundsMinor: 0,
        netSalesMinor: 100,
      },
    ],
    true,
  );
  assert.match(hourly, /"12:00"/);
});

test("menu performance lists every dish, applies edits, and keeps zero-sale rows", async () => {
  const result = await expand.operationsExpand(
    all,
    operationsQuery.parse({ period: "today" }),
    "menu",
    now,
  );
  assert.equal(result.view, "menu");
  if (result.view !== "menu") return;
  assert.ok(result.rows.length >= 70);
  const burgerRow = result.rows.find((row) => row.dishId === "sushinaa-burger");
  const calamariRow = result.rows.find(
    (row) => row.dishId === "crispy-calamari",
  );
  assert.equal(burgerRow?.quantity, 3);
  assert.equal(calamariRow?.quantity, 1);
  assert.ok(
    (result.rows.find((row) => row.quantity === 0)?.dishId ?? "").length > 0,
  );
  assert.equal(
    result.totals.quantity,
    result.rows.reduce((sum, row) => sum + row.quantity, 0),
  );
  const soldShare = result.rows
    .filter((row) => row.revenueMinor > 0)
    .reduce((sum, row) => sum + row.sharePct, 0);
  assert.ok(Math.abs(soldShare - 100) < 0.2);
});

test("branch comparison splits channel, tender, voids and scopes to one branch", async () => {
  const result = await expand.operationsExpand(
    all,
    operationsQuery.parse({ period: "today" }),
    "branches",
    now,
  );
  assert.equal(result.view, "branches");
  if (result.view !== "branches") return;
  const downtown = result.rows.find((row) => row.id === "down-town");
  const thumama = result.rows.find((row) => row.id === "al-thumama");
  const westBay = result.rows.find((row) => row.id === "west-bay");
  assert.equal(downtown?.paidSalesMinor, 8500);
  assert.equal(downtown?.orders, 3);
  assert.equal(downtown?.onlineOrders, 2);
  assert.equal(downtown?.staffOrders, 1);
  assert.equal(downtown?.cashMinor, 4000);
  assert.equal(downtown?.cardSadadMinor, 4500);
  assert.equal(downtown?.cancelledVoided, 1);
  assert.equal(thumama?.staffOrders, 1);
  assert.equal(thumama?.cardSadadMinor, 6000);
  assert.equal(westBay?.cancelledVoided, 1);
  assert.equal(westBay?.paidSalesMinor, 0);
  const scoped = await expand.operationsExpand(
    town,
    operationsQuery.parse({ period: "today" }),
    "branches",
    now,
  );
  assert.equal(scoped.view, "branches");
  if (scoped.view !== "branches") return;
  assert.deepEqual(
    scoped.rows.map((row) => row.id),
    ["down-town"],
  );
});

test("service expand reports branch stage averages, Qatar hours, and slowest orders", async () => {
  const result = await expand.operationsExpand(
    all,
    operationsQuery.parse({ period: "today" }),
    "service",
    now,
  );
  assert.equal(result.view, "service");
  if (result.view !== "service") return;
  const downtown = result.branches.find((row) => row.id === "down-town");
  assert.equal(downtown?.acceptMinutes, 3);
  assert.equal(downtown?.prepMinutes, 15);
  assert.equal(result.hours.length, 24);
  assert.equal(result.hours.find((row) => row.hour === "12")?.orders, 1);
  assert.equal(result.slowest[0]?.orderNumber, 101100003);
  assert.equal(result.slowest[0]?.channel, "staff");
  assert.ok(
    (result.slowest[0]?.totalMinutes ?? 0) >
      (result.slowest[1]?.totalMinutes ?? 0),
  );
});

test("period ledger uses Qatar buckets and subtracts coupons and voids from net sales", async () => {
  const today = await expand.operationsExpand(
    all,
    operationsQuery.parse({ period: "today" }),
    "ledger",
    now,
  );
  assert.equal(today.view, "ledger");
  if (today.view !== "ledger") return;
  assert.equal(today.hourly, true);
  assert.equal(today.rows.length, 24);
  const noon = today.rows.find((row) => row.key === "12");
  assert.equal(noon?.orders, 1);
  assert.equal(noon?.netSalesMinor, 4500);
  assert.equal(noon?.couponDiscountsMinor, 500);
  assert.equal(noon?.grossSalesMinor, 5000);
  const afternoon = today.rows.find((row) => row.key === "15");
  assert.equal(afternoon?.voidsRefundsMinor, 2500);
  const week = await expand.operationsExpand(
    all,
    operationsQuery.parse({ period: "7d" }),
    "ledger",
    now,
  );
  assert.equal(week.view, "ledger");
  if (week.view !== "ledger") return;
  assert.equal(week.hourly, false);
  assert.equal(
    week.rows.find((row) => row.key === "2026-11-04")?.netSalesMinor,
    7000,
  );
  const csv = await expand.operationsLedgerCsv(
    all,
    operationsQuery.parse({ period: "today" }),
    now,
  );
  assert.equal(csv.csv.startsWith("\uFEFF"), true);
  assert.match(csv.csv, /"12:00"/);
});
