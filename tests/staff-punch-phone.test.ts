import { test } from "node:test";
import assert from "node:assert/strict";
import { staffCreateBody } from "../src/ordering/staff-create/input";
import { ticketModel } from "../src/ordering/ticket";
import type { DbRow } from "../src/cms/sql";

function body(overrides: Record<string, unknown> = {}) {
  return {
    branchId: "west-bay",
    plate: "12345",
    idempotencyKey: "abcdefghijklmnop",
    lines: [
      { dishId: "dish-1", selection: {}, quantity: 1, expectedUnitMinor: 0 },
    ],
    ...overrides,
  };
}

test("staff punch phone is optional", () => {
  assert.equal(staffCreateBody.parse(body()).phone, "");
  assert.equal(staffCreateBody.parse(body({ phone: "" })).phone, "");
});

test("staff punch phone normalizes a Qatar mobile", () => {
  assert.equal(
    staffCreateBody.parse(body({ phone: "55512345" })).phone,
    "97455512345",
  );
  assert.equal(
    staffCreateBody.parse(body({ phone: "+974 5551 2345" })).phone,
    "97455512345",
  );
  assert.equal(
    staffCreateBody.parse(body({ phone: "97455512345" })).phone,
    "97455512345",
  );
});

test("staff punch phone rejects an invalid number", () => {
  assert.throws(() => staffCreateBody.parse(body({ phone: "123" })));
  assert.throws(() => staffCreateBody.parse(body({ phone: "25512345" })));
});

function staffRow(overrides: Partial<DbRow> = {}): DbRow {
  return {
    id: "SU-staff-1",
    snapshot: JSON.stringify({
      version: 2,
      branchName: "West Bay",
      lines: [
        {
          name: "Shrimp kunafa",
          nameAr: "روبيان كنافة",
          quantity: 1,
          totalMinor: 3500,
          categoryName: "Mains",
          categoryOrder: 1,
        },
      ],
      totalMinor: 3500,
      customer: { brand: "" },
    }),
    order_number: 1,
    created_at: "2026-11-26T12:00:00.000Z",
    total_minor: 3500,
    payment_method: "counter",
    paid_at: null,
    print_count: 0,
    printed_at: null,
    customer_name: "",
    customer_phone: "",
    car_plate: "12345",
    car_colour: "",
    car_model: "",
    instructions: "",
    order_surface: "staff",
    amended_at: null,
    ...overrides,
  } as DbRow;
}

test("staff ticket shows the phone when given, hides it when blank", () => {
  assert.equal(ticketModel(staffRow()).phone, "");
  assert.equal(
    ticketModel(staffRow({ customer_phone: "97455512345" })).phone,
    "55512345",
  );
});
