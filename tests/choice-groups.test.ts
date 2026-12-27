import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { menuSchema, normalizeStoredMenu } from "../src/cms/schema";
import {
  cloneSelection,
  formatChoiceGroupSelection,
  isChoiceGroupSelectionValid,
  isOptionSelectedInValue,
  toggleChoiceGroup,
} from "../src/catalog/choice-group";
import {
  defaultSelection,
  parseSelection,
  selectionLabel,
  serializeSelection,
} from "../src/ordering/price";
import {
  choiceGroups,
  isOptionSelected,
  withChoice,
} from "../src/ordering/choice-groups";
import { validCheckoutSelection } from "../src/ordering/checkout/validation";
import { ticketModel } from "../src/ordering/ticket";
import { strings } from "../src/i18n/copy";
import type { DbRow } from "../src/cms/sql";

const seed = menuSchema.parse(
  JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
);
const tempCali = seed.dishes.find((d) => d.id === "tempura-california-roll")!;
const crabSticks = seed.dishes.find((d) => d.id === "crabsticks-roll")!;
const burrito = seed.dishes.find((d) => d.id === "agr-burrito")!;
const tempuraRoll = seed.dishes.find((d) => d.id === "tempura-roll")!;

test("toggleChoiceGroup supports single-select, multi-select, minimum one choice, and exclusive clear", () => {
  assert.equal(tempCali.kind.type, "roll");
  const topping = tempCali.kind.topping!;
  assert.equal(topping.multiple, true);

  // Start with sesame; adding orange-caviar produces sorted array containing both
  let val = toggleChoiceGroup(topping, "sesame", "orange-caviar");
  assert.deepEqual(val, ["orange-caviar", "sesame"]);

  // Cannot deselect down to zero choices
  assert.equal(toggleChoiceGroup(topping, "sesame", "sesame"), "sesame");

  // Tapping an exclusive option ("none") clears the others
  val = toggleChoiceGroup(topping, val, "none");
  assert.equal(val, "none");

  // Tapping a normal option while "none" is selected drops "none"
  val = toggleChoiceGroup(topping, val, "sesame");
  assert.equal(val, "sesame");

  // Toggling an existing option off when 2+ are selected collapses back to scalar string
  val = toggleChoiceGroup(topping, ["orange-caviar", "sesame"], "sesame");
  assert.equal(val, "orange-caviar");

  // Single-select group always replaces instead of accumulating
  assert.equal(crabSticks.kind.type, "roll");
  const style = crabSticks.kind.style!;
  assert.equal(Boolean(style.multiple), false);
  assert.equal(toggleChoiceGroup(style, "regular", "spicy"), "spicy");
});

test("validation rejects invalid combinations while accepting multiple toppings", () => {
  assert.equal(tempCali.kind.type, "roll");
  const topping = tempCali.kind.topping!;

  assert.equal(
    isChoiceGroupSelectionValid(topping, ["sesame", "orange-caviar"]),
    true,
  );
  assert.equal(isChoiceGroupSelectionValid(topping, "none"), true);
  assert.equal(isChoiceGroupSelectionValid(topping, ["sesame", "none"]), false);
  assert.equal(isChoiceGroupSelectionValid(topping, []), false);
  assert.equal(
    isChoiceGroupSelectionValid(topping, ["sesame", "sesame"]),
    false,
  );
  assert.equal(
    isChoiceGroupSelectionValid(topping, ["sesame", "unknown"]),
    false,
  );

  const baseSel = defaultSelection(tempCali);
  assert.equal(
    validCheckoutSelection(tempCali, {
      ...baseSel,
      topping: ["orange-caviar", "sesame"],
    }),
    true,
  );
  assert.equal(
    validCheckoutSelection(tempCali, {
      ...baseSel,
      topping: ["sesame", "none"],
    }),
    false,
  );

  // Roll filling group (tempura-roll) is also multi-select
  const fillingSel = defaultSelection(tempuraRoll);
  assert.equal(
    validCheckoutSelection(tempuraRoll, {
      ...fillingSel,
      topping: ["cheese", "spicy-mayo"],
    }),
    true,
  );

  // Single-select groups reject arrays > 1
  const styleSel = defaultSelection(crabSticks);
  assert.equal(
    validCheckoutSelection(crabSticks, {
      ...styleSel,
      style: ["regular", "spicy"],
    }),
    false,
  );
  const burritoSel = defaultSelection(burrito);
  assert.equal(
    validCheckoutSelection(burrito, { ...burritoSel, cut: ["half", "four"] }),
    false,
  );
});

test("selectionLabel, ticketModel, and serializeSelection/parseSelection handle multi-select in menu order", () => {
  const en = strings("en", seed.copy);
  const ar = strings("ar", seed.copy);
  const baseSel = defaultSelection(tempCali);
  const multiSel = { ...baseSel, topping: ["sesame", "orange-caviar"] };

  // Menu order puts Sesame before Orange caviar regardless of array order
  assert.equal(
    formatChoiceGroupSelection(
      (tempCali.kind as Extract<typeof tempCali.kind, { type: "roll" }>)
        .topping!,
      ["orange-caviar", "sesame"],
      "en",
    ),
    "Sesame, Orange caviar",
  );
  assert.equal(
    selectionLabel(tempCali, multiSel, "en", en),
    "6 pcs · Sesame, Orange caviar",
  );
  assert.equal(
    selectionLabel(tempCali, multiSel, "ar", ar),
    `6 ${ar.pcs} · سمسم، كفيار برتقالي`,
  );

  const roundTripped = parseSelection(serializeSelection(multiSel));
  assert.deepEqual(roundTripped, {
    protein: "tempura",
    pieces: 6,
    topping: ["orange-caviar", "sesame"],
  });
  assert.equal(
    serializeSelection({ ...baseSel, topping: ["sesame", "orange-caviar"] }),
    serializeSelection({ ...baseSel, topping: ["orange-caviar", "sesame"] }),
  );

  // Kitchen ticket prints both selected toppings
  const row = {
    id: "SU-multi-1",
    snapshot: JSON.stringify({
      version: 2,
      branchName: "Legtafiya",
      lines: [
        {
          name: tempCali.name,
          nameAr: tempCali.nameAr,
          quantity: 1,
          totalMinor: 4200,
          categoryName: "California rolls",
          categoryOrder: 1,
          kind: tempCali.kind,
          selection: multiSel,
        },
      ],
      totalMinor: 4200,
    }),
    order_number: 7,
    branch_id: "west-bay",
    created_at: "2026-12-01T12:00:00.000Z",
    total_minor: 4200,
    payment_method: "counter",
    paid_at: null,
    print_count: 0,
    printed_at: null,
    customer_name: "",
    customer_phone: "",
    car_plate: "Q999",
    car_colour: "",
    car_model: "",
    instructions: "",
    order_surface: "staff",
    amended_at: null,
  } as unknown as DbRow;
  const ticket = ticketModel(row);
  assert.equal(
    ticket.groups[0].lines[0].options,
    "6 pcs · Sesame, Orange caviar",
  );
});

test("ordering choiceGroups projection, withChoice, and cloneSelection work without mutation", () => {
  const groups = choiceGroups(tempCali, defaultSelection(tempCali), "en");
  const toppingGroup = groups.find((g) => g.key === "topping")!;
  assert.equal(toppingGroup.multi, true);
  assert.equal(toppingGroup.selectMany, true);

  const initial = defaultSelection(tempCali);
  const both = withChoice(tempCali, initial, "topping", "orange-caviar");
  assert.deepEqual(both.topping, ["orange-caviar", "sesame"]);
  assert.equal(initial.topping, "sesame"); // original unmutated

  assert.equal(isOptionSelected(both, "topping", "sesame"), true);
  assert.equal(isOptionSelected(both, "topping", "orange-caviar"), true);
  assert.equal(isOptionSelected(both, "topping", "none"), false);

  // Substring safety: single string "orange-caviar" must not match "caviar"
  assert.equal(isOptionSelectedInValue("orange-caviar", "caviar"), false);

  const copied = cloneSelection(both);
  (copied.topping as string[]).push("extra");
  assert.deepEqual(both.topping, ["orange-caviar", "sesame"]);
});

test("normalizeStoredMenu defaults legacy roll toppings to multi-select while respecting explicit false", () => {
  const legacy = structuredClone(seed);
  const dish = legacy.dishes.find((d) => d.id === "tempura-california-roll")!;
  if (dish.kind.type !== "roll" || !dish.kind.topping)
    throw new Error("expected roll");
  delete dish.kind.topping.multiple;
  for (const o of dish.kind.topping.options) delete o.exclusive;

  const parsed = menuSchema.parse(normalizeStoredMenu(legacy));
  const upgraded = parsed.dishes.find(
    (d) => d.id === "tempura-california-roll",
  )!;
  if (upgraded.kind.type !== "roll" || !upgraded.kind.topping)
    throw new Error("expected roll");
  assert.equal(upgraded.kind.topping.multiple, true);
  assert.equal(
    upgraded.kind.topping.options.find((o) => o.id === "none")?.exclusive,
    true,
  );

  // Explicit single-select override stays false
  const single = structuredClone(seed);
  const overrideDish = single.dishes.find(
    (d) => d.id === "tempura-california-roll",
  )!;
  if (overrideDish.kind.type !== "roll" || !overrideDish.kind.topping)
    throw new Error("expected roll");
  overrideDish.kind.topping.multiple = false;
  const parsedSingle = menuSchema.parse(normalizeStoredMenu(single));
  const kept = parsedSingle.dishes.find(
    (d) => d.id === "tempura-california-roll",
  )!;
  if (kept.kind.type !== "roll" || !kept.kind.topping)
    throw new Error("expected roll");
  assert.equal(kept.kind.topping.multiple, false);
});
