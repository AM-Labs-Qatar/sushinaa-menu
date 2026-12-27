import type { Dish } from "@/catalog/types";
import { choiceGroups } from "@/ordering/choice-groups";
import { defaultSelection, isSelectionComplete } from "@/ordering/price";

/** A dish with no choice groups or modifiers can go straight into the cart. */
export function isSimplePunchDish(dish: Dish): boolean {
  const selection = defaultSelection(dish);
  return (
    choiceGroups(dish, selection, "en").length === 0 &&
    isSelectionComplete(dish, selection)
  );
}
