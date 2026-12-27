import { test } from "node:test";
import assert from "node:assert/strict";
import { staffEditApprovalAction } from "../src/ordering/edit-approval";

test("admin never needs a supervisor approval for edits", () => {
  assert.equal(
    staffEditApprovalAction({
      role: "admin",
      status: "preparing",
      paidAt: null,
      kind: "void",
    }),
    null,
  );
  assert.equal(
    staffEditApprovalAction({
      role: "admin",
      status: "preparing",
      paidAt: null,
      kind: "order_discount",
    }),
    null,
  );
});

test("staff discounts always need a discount approval", () => {
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "placed",
      paidAt: null,
      kind: "order_discount",
    }),
    "discount",
  );
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "placed",
      paidAt: null,
      kind: "line_discount",
    }),
    "discount",
  );
});

test("before acceptance, non-discount staff edits need no approval", () => {
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "placed",
      paidAt: null,
      kind: "add_item",
    }),
    null,
  );
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "placed",
      paidAt: null,
      kind: "void",
    }),
    null,
  );
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "placed",
      paidAt: null,
      kind: "qty",
      currentQuantity: 2,
      nextQuantity: 1,
    }),
    null,
  );
});

test("after acceptance, staff may add items or raise qty without a PIN", () => {
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "preparing",
      paidAt: null,
      kind: "add_item",
    }),
    null,
  );
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "accepted",
      paidAt: null,
      kind: "qty",
      currentQuantity: 1,
      nextQuantity: 3,
    }),
    null,
  );
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "ready",
      paidAt: null,
      kind: "add_item",
    }),
    null,
  );
});

test("after acceptance, remove or reduce still needs edit_order approval", () => {
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "preparing",
      paidAt: null,
      kind: "void",
    }),
    "edit_order",
  );
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "preparing",
      paidAt: null,
      kind: "qty",
      currentQuantity: 3,
      nextQuantity: 1,
    }),
    "edit_order",
  );
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "preparing",
      paidAt: null,
      kind: "qty",
      currentQuantity: 2,
      nextQuantity: 2,
    }),
    "edit_order",
  );
});

test("a paid order still gates reductive and other edits, not add_item", () => {
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "paid",
      paidAt: "2026-01-01T00:00:00.000Z",
      kind: "add_item",
    }),
    null,
  );
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "paid",
      paidAt: "2026-01-01T00:00:00.000Z",
      kind: "void",
    }),
    "edit_order",
  );
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "paid",
      paidAt: "2026-01-01T00:00:00.000Z",
      kind: "line_price",
    }),
    "edit_order",
  );
});

test("raising qty on a complimentary line still needs edit_order approval", () => {
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "preparing",
      paidAt: null,
      kind: "qty",
      currentQuantity: 1,
      nextQuantity: 3,
      expandsFreeEntitlement: true,
    }),
    "edit_order",
  );
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "preparing",
      paidAt: null,
      kind: "qty",
      currentQuantity: 1,
      nextQuantity: 3,
      expandsFreeEntitlement: false,
    }),
    null,
  );
});

test("raising qty that keeps the order total flat still needs edit_order approval", () => {
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "preparing",
      paidAt: null,
      kind: "qty",
      currentQuantity: 1,
      nextQuantity: 4,
      expandsFreeEntitlement: true,
    }),
    "edit_order",
  );
});

test("adding an item under a full order waiver still needs edit_order approval", () => {
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "preparing",
      paidAt: null,
      kind: "add_item",
      expandsFreeEntitlement: true,
    }),
    "edit_order",
  );
  assert.equal(
    staffEditApprovalAction({
      role: "branch_staff",
      status: "preparing",
      paidAt: null,
      kind: "add_item",
      expandsFreeEntitlement: false,
    }),
    null,
  );
});
