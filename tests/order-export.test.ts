import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareTestDb } from "./helpers/test-db";
import { menuSchema } from "../src/cms/schema";
import { orderQuery } from "../src/ordering/contracts";
import type { WorkingLine } from "../src/ordering/edits";
import { preferredPieces } from "../src/ordering/price";
import {
  countOrderItems,
  csvCell,
  formatExportLineOptions,
  formatOrderExportRow,
  formatOrderLineItems,
  ORDER_EXPORT_HEADERS,
  orderExportHeaderRow,
} from "../src/ordering/order-export";

const menu = menuSchema.parse(
  JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
);

function makeLine(overrides: Partial<WorkingLine> = {}): WorkingLine {
  return {
    id: "L0",
    dishId: "crab-california-roll",
    name: "Crab California Roll",
    nameAr: "كراب كاليفورنيا رول",
    quantity: 1,
    unitMinor: 3500,
    note: "",
    voided: false,
    compliment: false,
    discount: null,
    selection: {},
    categoryName: "Sushi",
    categoryNameAr: "سوشي",
    categoryOrder: 0,
    ...overrides,
  };
}

describe("order-export pure formatters", () => {
  test("header row includes all 8 expected columns ending with Item Count and Items", () => {
    assert.deepEqual(ORDER_EXPORT_HEADERS, [
      "Order",
      "Branch",
      "Status",
      "Created (Qatar)",
      "Total QAR",
      "Payment",
      "Item Count",
      "Items",
    ]);
    assert.equal(
      orderExportHeaderRow(),
      '"Order","Branch","Status","Created (Qatar)","Total QAR","Payment","Item Count","Items"',
    );
  });

  test("csvCell escapes quotes and neutralizes spreadsheet formula prefixes", () => {
    assert.equal(csvCell('Crab "Special" Roll'), '"Crab ""Special"" Roll"');
    assert.equal(csvCell("=SUM(A1:A2)"), '"\'=SUM(A1:A2)"');
    assert.equal(csvCell(" +123"), '"\' +123"');
    assert.equal(csvCell("@cmd"), '"\'@cmd"');
    assert.equal(csvCell("-42"), '"\'-42"');
  });

  test("formats simple dishes and joins multiple items with semicolons", () => {
    const lines = [
      makeLine({ id: "L0", name: "Crab California Roll", quantity: 5 }),
      makeLine({ id: "L1", name: "Chicken Fried Rice", quantity: 1 }),
      makeLine({ id: "L2", name: "Garden Splash", quantity: 1 }),
    ];
    assert.equal(countOrderItems(lines), 7);
    assert.equal(
      formatOrderLineItems(lines),
      "5x Crab California Roll; 1x Chicken Fried Rice; 1x Garden Splash",
    );
  });

  test("formats roll options including multi-select toppings with commas and no middle dots", () => {
    const rollDish = menu.dishes.find(
      (d) =>
        d.kind.type === "roll" &&
        Boolean(d.kind.topping) &&
        d.kind.proteins.length > 0,
    );
    assert.ok(rollDish && rollDish.kind.type === "roll");
    const protein = rollDish.kind.proteins[0];
    const pieces = preferredPieces(protein.prices);
    const toppingIds = rollDish.kind
      .topping!.options.filter((o) => !o.exclusive)
      .slice(0, 2)
      .map((o) => o.id);
    assert.ok(toppingIds.length >= 1);

    const line = makeLine({
      dishId: rollDish.id,
      name: rollDish.name,
      quantity: 2,
      kind: rollDish.kind,
      freeDips: rollDish.freeDips,
      extras: rollDish.extras,
      selection: {
        protein: protein.id,
        pieces,
        topping: toppingIds.length > 1 ? toppingIds : toppingIds[0],
      },
    });
    const opts = formatExportLineOptions(line);
    assert.equal(opts.includes("·"), false);
    assert.ok(opts.includes(`${pieces} pcs`));
    const expectedToppingNames = toppingIds.map(
      (id) =>
        rollDish.kind.type === "roll" &&
        rollDish.kind.topping!.options.find((o) => o.id === id)!.name,
    );
    for (const toppingName of expectedToppingNames) {
      assert.ok(opts.includes(String(toppingName)));
    }
    assert.equal(formatOrderLineItems([line]), `2x ${rollDish.name} (${opts})`);
  });

  test("excludes voided lines, marks complimentary lines, and keeps legacy optionless lines readable", () => {
    const voided = makeLine({
      id: "L0",
      name: "Voided Dish",
      quantity: 3,
      voided: true,
    });
    const comp = makeLine({
      id: "L1",
      name: "Sushinaa Burger",
      quantity: 1,
      compliment: true,
    });
    const row = formatOrderExportRow({
      orderNumber: 104413026,
      branchId: "al-thumama",
      status: "completed",
      createdAt: "2026-12-01T19:54:00.000Z",
      totalMinor: 0,
      paidAt: "2026-12-01T19:54:00.000Z",
      paymentMethod: "cash",
      lines: [voided, comp],
    });
    assert.equal(countOrderItems([voided, comp]), 1);
    assert.equal(
      formatOrderLineItems([voided, comp]),
      "1x Sushinaa Burger (Comp)",
    );
    assert.equal(
      row,
      '"104413026","al-thumama","completed","01-12-2026 10:54 pm","0.00","Cash","1","1x Sushinaa Burger (Comp)"',
    );
  });
});

describe("order-export DB projection", () => {
  let dir: string;
  let db: (typeof import("../src/cms/db"))["db"];
  let orders: typeof import("../src/ordering/orders");

  const all = { kind: "all" as const };
  const orderId = "SU-00000000-0000-4000-8000-000000000101";
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Qatar",
  }).format(new Date(Date.now() - 86_400_000));
  const createdAt = new Date(`${day}T12:00:00+03:00`).toISOString();

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "sn-order-export-"));
    process.env.CMS_DATABASE_URL = `file:${dir}/export.db`;
    process.env.CMS_DATABASE_AUTH_TOKEN = "";
    process.env.VERCEL = "";
    process.env.VERCEL_ENV = "";
    await prepareTestDb(process.env.CMS_DATABASE_URL);
    ({ db } = await import("../src/cms/db"));
    const repo = await import("../src/ordering/checkout/repository");
    await repo.initOrders();
    orders = await import("../src/ordering/orders");

    const snapshotLines = [
      {
        dishId: "d1",
        name: "Crab California Roll",
        nameAr: "كراب",
        quantity: 2,
        unitMinor: 3500,
        selection: {},
      },
      {
        dishId: "d2",
        name: "Chicken Fried Rice",
        nameAr: "أرز",
        quantity: 1,
        unitMinor: 3000,
        selection: {},
      },
      {
        dishId: "d3",
        name: "Garden Splash",
        nameAr: "جاردن",
        quantity: 1,
        unitMinor: 1800,
        selection: {},
      },
      {
        dishId: "d4",
        name: "Tiger Roll",
        nameAr: "تايجر",
        quantity: 1,
        unitMinor: 4200,
        selection: {},
      },
    ];
    await db.execute({
      sql: "INSERT INTO orders(id,branch_id,status,payment_method,paid_at,session_hash,idempotency_key,request_hash,snapshot,total_minor,currency,customer_name,customer_phone,car_plate,created_at,updated_at,order_number) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      args: [
        orderId,
        "legtafiya",
        "completed",
        "card",
        createdAt,
        "sess",
        "idem-1",
        "req-1",
        JSON.stringify({ lines: snapshotLines, customer: { brand: "toyota" } }),
        18500,
        "QAR",
        "Guest Export",
        "55551234",
        "Q123",
        createdAt,
        createdAt,
        31201018,
      ],
    });
    await db.execute({
      sql: "INSERT INTO audit(at,action,entity_type,entity_id,diff) VALUES (?,'order.status','order',?,?)",
      args: [
        createdAt,
        orderId,
        JSON.stringify({ status: { from: "ready", to: "completed" } }),
      ],
    });

    const edits = [
      { kind: "qty", lineId: "L0", quantity: 5 },
      { kind: "void", lineId: "L3" },
      {
        kind: "add_item",
        line: {
          id: "A1",
          dishId: "d5",
          name: "Sushinaa Burger",
          nameAr: "برجر",
          quantity: 1,
          unitMinor: 3200,
          note: "",
          voided: false,
          compliment: false,
          discount: null,
          selection: {},
          categoryName: "Mains",
          categoryNameAr: "",
          categoryOrder: 1,
        },
      },
    ];
    for (let i = 0; i < edits.length; i++) {
      const payload = edits[i];
      await db.execute({
        sql: "INSERT INTO order_edits(id,order_id,kind,line_id,payload,reason_code,before_total_minor,after_total_minor,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
        args: [
          `edit-${i}`,
          orderId,
          payload.kind,
          "lineId" in payload ? (payload.lineId ?? null) : null,
          JSON.stringify(payload),
          "customer_request",
          18500,
          18500,
          new Date(`${day}T12:0${i + 1}:00+03:00`).toISOString(),
        ],
      });
    }
  });

  after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("listOrders keeps UI list compact by default and returns full post-edit lines when includeAllLines is true", async () => {
    const query = orderQuery.parse({ view: "history", from: day, to: day });

    const compact = await orders.listOrders(all, query);
    assert.equal(compact.rows.length, 1);
    assert.equal("lines" in compact.rows[0], false);
    assert.equal(compact.rows[0].items?.length, 3);
    assert.equal(compact.rows[0].itemCount, 8);

    const exported = await orders.listOrders(all, query, undefined, {
      includeAllLines: true,
    });
    assert.equal(exported.rows.length, 1);
    const row = exported.rows[0] as (typeof exported.rows)[number] & {
      lines?: WorkingLine[];
    };
    assert.ok(row.lines);
    assert.equal(row.lines.length, 4);
    assert.equal(
      formatOrderLineItems(row.lines),
      "5x Crab California Roll; 1x Chicken Fried Rice; 1x Garden Splash; 1x Sushinaa Burger",
    );
    assert.equal(countOrderItems(row.lines), 8);
  });
});
