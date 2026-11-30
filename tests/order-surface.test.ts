import { test } from "node:test";
import assert from "node:assert/strict";
import {
  kitchenDestination,
  kitchenFulfilmentLabel,
  orderSurfaceFromStorefront,
  ORDER_SURFACE_CMS_SQL,
  ORDER_SURFACE_PICKUP,
  ORDER_SURFACE_STAFF,
} from "../src/ordering/surface";
import { CMS_KITCHEN } from "../src/ordering/visibility";

test("customer storefronts map to CMS pickup surface (menu is view-only)", () => {
  assert.equal(orderSurfaceFromStorefront("pickup"), ORDER_SURFACE_PICKUP);
  assert.equal(orderSurfaceFromStorefront("menu"), ORDER_SURFACE_PICKUP);
});

test("staff and pickup surfaces are CMS kitchen only", () => {
  assert.equal(kitchenDestination(ORDER_SURFACE_STAFF), "cms");
  assert.equal(kitchenDestination(ORDER_SURFACE_PICKUP), "cms");
  assert.equal(kitchenFulfilmentLabel(ORDER_SURFACE_STAFF), "STAFF POS");
  assert.equal(kitchenFulfilmentLabel(ORDER_SURFACE_PICKUP), "CAR PICKUP");
  assert.match(ORDER_SURFACE_CMS_SQL, /staff/);
  assert.match(CMS_KITCHEN, /order_surface = 'staff'/);
});
