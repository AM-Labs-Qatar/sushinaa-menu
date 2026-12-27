import type {
  ChoiceGroup,
  ChoiceValue,
  Dish,
  Selection,
} from "@/catalog/types";
import { pickName, type Lang } from "@/i18n/localize";

/** Extract selected option IDs in canonical list order (empty when unset). */
export function selectedChoiceIds(value: ChoiceValue | undefined): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? [...value] : [value];
}

/**
 * Canonical storage form for a choice-group selection:
 * undefined when empty, scalar string for 1 pick (preserving existing serialized keys),
 * sorted unique string[] for 2+ picks (deterministic order-independent equality).
 */
export function normalizeChoiceValue(
  ids: readonly string[],
): ChoiceValue | undefined {
  const unique = [...new Set(ids)].filter(Boolean).sort();
  if (unique.length === 0) return undefined;
  return unique.length === 1 ? unique[0] : unique;
}

/** Membership check that handles scalar string, string[], or undefined safely. */
export function isOptionSelectedInValue(
  value: ChoiceValue | undefined,
  optionId: string,
): boolean {
  if (value === undefined) return false;
  return Array.isArray(value) ? value.includes(optionId) : value === optionId;
}

/**
 * Apply an option tap to a choice group following domain invariants:
 * - Single-select groups replace the selection with the tapped option ID.
 * - Multi-select exclusive options (e.g. "None") clear all other picks in the group.
 * - Tapping a normal option in a multi-select group strips exclusive options first,
 *   then toggles the option while keeping at least 1 choice selected.
 */
export function toggleChoiceGroup(
  group: ChoiceGroup,
  current: ChoiceValue | undefined,
  optionId: string,
): ChoiceValue | undefined {
  const target = group.options.find((option) => option.id === optionId);
  if (!target) return current;
  if (!group.multiple) return optionId;
  if (target.exclusive) return optionId;

  const exclusiveIds = new Set(
    group.options
      .filter((option) => option.exclusive)
      .map((option) => option.id),
  );
  const currentNonExclusive = selectedChoiceIds(current).filter(
    (id) => !exclusiveIds.has(id),
  );
  if (currentNonExclusive.includes(optionId)) {
    const remaining = currentNonExclusive.filter((id) => id !== optionId);
    return remaining.length >= 1
      ? normalizeChoiceValue(remaining)
      : normalizeChoiceValue(currentNonExclusive);
  }
  return normalizeChoiceValue([...currentNonExclusive, optionId]);
}

/**
 * Validate a selection against a catalog ChoiceGroup:
 * - Requires at least 1 valid option ID with no duplicates.
 * - Single-select groups accept exactly 1 option ID.
 * - Multi-select groups forbid mixing an exclusive option with other options.
 */
export function isChoiceGroupSelectionValid(
  group: ChoiceGroup,
  value: ChoiceValue | undefined,
): boolean {
  const ids = selectedChoiceIds(value);
  if (ids.length === 0) return false;
  if (new Set(ids).size !== ids.length) return false;
  if (!group.multiple && ids.length > 1) return false;

  const byId = new Map(group.options.map((option) => [option.id, option]));
  for (const id of ids) {
    if (!byId.has(id)) return false;
  }
  if (ids.length > 1 && ids.some((id) => byId.get(id)?.exclusive)) {
    return false;
  }
  return true;
}

/** Format selected options in catalog option order (for tickets, receipts, and cart lines). */
export function formatChoiceGroupSelection(
  group: ChoiceGroup,
  value: ChoiceValue | undefined,
  lang: Lang,
): string {
  const selected = new Set(selectedChoiceIds(value));
  if (selected.size === 0) return "";
  const names = group.options
    .filter((option) => selected.has(option.id))
    .map((option) => pickName(option, lang));
  return names.join(lang === "ar" ? "، " : ", ");
}

/** Map a selection key to the catalog ChoiceGroup it belongs to on a dish, if any. */
export function choiceGroupForKey(
  dish: Pick<Dish, "kind">,
  key: string,
): ChoiceGroup | undefined {
  const kind = dish.kind;
  if (kind.type === "roll") {
    if (key === "topping") return kind.topping;
    if (key === "style") return kind.style;
    return undefined;
  }
  if (kind.type === "size-price") {
    return key === "flavor" ? kind.flavors : undefined;
  }
  if (kind.type === "addons") {
    return kind.freeChoices?.find((group) => group.id === key);
  }
  return undefined;
}

function cloneValue(value: ChoiceValue | undefined): ChoiceValue | undefined {
  return Array.isArray(value) ? [...value] : value;
}

/** Deep copy of a Selection so array-valued fields never share mutable references. */
export function cloneSelection(sel: Selection): Selection {
  return {
    ...sel,
    starters: sel.starters ? [...sel.starters] : undefined,
    extras: sel.extras ? [...sel.extras] : undefined,
    picks: sel.picks ? [...sel.picks] : undefined,
    flavor: cloneValue(sel.flavor),
    topping: cloneValue(sel.topping),
    style: cloneValue(sel.style),
    cut: cloneValue(sel.cut),
    dip: cloneValue(sel.dip),
  };
}
