import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { menuSchema } from "../src/cms/schema";
import { isSimplePunchDish } from "../src/ordering/staff-punch-simple";

const seed = menuSchema.parse(
  JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
);

test("simple dishes with no choice groups punch straight into the cart", () => {
  const simple = seed.dishes.find(
    (dish) =>
      dish.kind.type === "simple" &&
      !dish.extras?.length &&
      !dish.freeDips?.length,
  );
  const roll = seed.dishes.find((dish) => dish.kind.type === "roll");
  assert.ok(simple);
  assert.ok(roll);
  assert.equal(isSimplePunchDish(simple), true);
  assert.equal(isSimplePunchDish(roll), false);
  assert.equal(
    isSimplePunchDish({
      ...simple,
      extras: [{ id: "chili", name: "Chili", nameAr: "فلفل", priceQar: 1 }],
    }),
    false,
  );
});
