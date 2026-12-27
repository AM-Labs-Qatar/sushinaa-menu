import { test } from "node:test";
import assert from "node:assert/strict";
import { describeTicketChanges } from "../src/ordering/ticket-changes";
import type { ResolvedEdit, WorkingLine } from "../src/ordering/edits";

const baseLine: WorkingLine = {
  id: "L0",
  dishId: "shrimp-kunafa",
  name: "Shrimp Kunafa",
  nameAr: "كنافة روبيان",
  quantity: 1,
  unitMinor: 3500,
  note: "",
  voided: false,
  compliment: false,
  discount: null,
  selection: {},
  categoryName: "Starters",
  categoryNameAr: "المقبلات",
  categoryOrder: 0,
};

test("describeTicketChanges formats each edit kind cleanly in sequence", () => {
  const edits: ResolvedEdit[] = [
    { kind: "qty", lineId: "L0", quantity: 2 },
    {
      kind: "add_item",
      line: {
        ...baseLine,
        id: "A-1",
        dishId: "redbull",
        name: "Red Bull",
        quantity: 1,
        unitMinor: 1500,
      },
    },
    {
      kind: "line_discount",
      lineId: "L0",
      discount: { mode: "amount", amountMinor: 500 },
    },
    { kind: "order_discount", discount: { mode: "percent", bp: 1000 } },
    { kind: "void", lineId: "A-1" },
  ];

  assert.deepEqual(describeTicketChanges([baseLine], edits), [
    "Qty Shrimp Kunafa: 1 → 2",
    "Added 1 × Red Bull",
    "Discount Shrimp Kunafa: 5.00 QAR",
    "Order discount: 10%",
    "Removed Red Bull",
  ]);
});

test("describeTicketChanges returns empty list when there are no edits", () => {
  assert.deepEqual(describeTicketChanges([baseLine], []), []);
});
