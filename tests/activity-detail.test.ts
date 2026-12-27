import assert from "node:assert/strict";
import { test } from "node:test";
import {
  detailLine,
  type ActivityRow,
} from "../src/components/admin/activity-detail";

const base: ActivityRow = {
  id: 1,
  at: "2026-11-29T10:00:00.000Z",
  actor: "Sara",
  action: "order.edited",
  entityType: "order",
  entityId: "order-1",
  label: "goodwill",
  diff: null,
  ip: null,
  userAgent: null,
  orderNumber: null,
  paymentReference: null,
};

test("detailLine does not crash on an order.edited row whose note is null", () => {
  // Regression: an order edited without a note wrote diff { …, note: null },
  // and reading change.from on null threw during render, taking down the
  // whole Activity tab behind the generic "Unable to load the CMS" screen.
  const line = detailLine({
    ...base,
    diff: { total: { from: 1500, to: 1400 }, reason: "goodwill", note: null },
  });
  assert.match(line, /total: 1500→1400/);
  assert.doesNotMatch(line, /note/);
});

test("detailLine skips other non-object diff values instead of crashing", () => {
  const line = detailLine({
    ...base,
    diff: {
      total: { from: 1500, to: 1400 },
      reason: "goodwill",
      note: "called the customer",
    },
  });
  assert.equal(line, "Sara · total: 1500→1400");
});

test("detailLine renders { from, to } changes exactly as before", () => {
  const line = detailLine({
    ...base,
    action: "item.update",
    diff: { name: { from: "Old", to: "New" }, price: { from: 100, to: 120 } },
  });
  assert.equal(line, "Sara · name: Old→New · price: 100→120");
});
