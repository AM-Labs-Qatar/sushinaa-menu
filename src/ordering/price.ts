import type {
  ChoiceValue,
  DietFilter,
  Dish,
  Extra,
  PieceCount,
  PiecePrices,
  Selection,
} from "@/catalog/types";
import {
  formatChoiceGroupSelection,
  isChoiceGroupSelectionValid,
  normalizeChoiceValue,
  selectedChoiceIds,
} from "@/catalog/choice-group";
import { saleIsLower } from "@/cms/sale-price";
import type { Copy } from "@/i18n/copy";
import { pickName, type Lang } from "@/i18n/localize";

export type ShownPrice = {
  chargeQar: number;
  /** Struck base/list total. Never written back to the menu. */
  wasQar: number | null;
};

/** Base is the list price. Optional sale is what the guest pays when lower. */
function leaf(base: number, sale: number | undefined) {
  const onSale = sale != null && saleIsLower(sale, base);
  return {
    charge: onSale ? sale : base,
    list: base,
  };
}

function quoteLeaves(
  dish: Dish,
  sel: Selection,
): { charge: number; list: number }[] {
  const kind = dish.kind;
  const extrasList = kind.type === "addons" ? kind.extras : dish.extras;
  const selectedExtras = sel.extras ?? [];
  const extraLeaves = selectedExtras.map((id) => {
    const ex = extrasList?.find((e) => e.id === id);
    if (!ex) return leaf(0, undefined);
    return leaf(ex.priceQar, ex.saleQar);
  });

  let base: { charge: number; list: number };
  switch (kind.type) {
    case "simple":
    case "deal-box":
    case "party-box":
    case "addons":
      base = leaf(kind.priceQar, kind.saleQar);
      break;
    case "spicy-toggle":
      base = sel.spicy
        ? leaf(kind.spicyQar, kind.spicySaleQar)
        : leaf(kind.mildQar, kind.mildSaleQar);
      break;
    case "sauce-price": {
      const sauce =
        kind.sauces.find((s) => s.id === sel.sauce) ?? kind.sauces[0];
      base = sauce ? leaf(sauce.priceQar, sauce.saleQar) : leaf(0, undefined);
      break;
    }
    case "roll": {
      const protein =
        kind.proteins.find((p) => p.id === sel.protein) ?? kind.proteins[0];
      const pieces = (sel.pieces ??
        preferredPieces(protein.prices)) as PieceCount;
      let list = protein.prices[pieces];
      let sale = protein.saleQar?.[String(pieces)];
      if (list == null) {
        const fallback = preferredPieces(protein.prices);
        list = protein.prices[fallback] ?? 0;
        sale = protein.saleQar?.[String(fallback)];
      }
      base = leaf(list, sale);
      break;
    }
    case "size-price": {
      const size = kind.sizes.find((s) => s.id === sel.size) ?? kind.sizes[0];
      base = size ? leaf(size.priceQar, size.saleQar) : leaf(0, undefined);
      break;
    }
  }
  return [base, ...extraLeaves];
}

/** Payable riyals for this selection (sale when set, else base). */
export function unitPrice(dish: Dish, sel: Selection): number {
  return quoteLeaves(dish, sel).reduce((sum, item) => sum + item.charge, 0);
}

/** Charge plus a strike on the base when a sale applies. */
export function shownPrice(dish: Dish, sel: Selection): ShownPrice {
  const leaves = quoteLeaves(dish, sel);
  const chargeQar = leaves.reduce((sum, item) => sum + item.charge, 0);
  const listQar = leaves.reduce((sum, item) => sum + item.list, 0);
  return {
    chargeQar,
    wasQar: listQar > chargeQar ? listQar : null,
  };
}

/** One leaf. Pass base then optional sale. */
export function shownLeaf(baseQar: number, saleQar?: number): ShownPrice {
  const priced = leaf(baseQar, saleQar);
  return {
    chargeQar: priced.charge,
    wasQar: priced.list > priced.charge ? priced.list : null,
  };
}

function charged(base: number, sale?: number) {
  return sale != null && saleIsLower(sale, base) ? sale : base;
}

export function preferredPieces(prices: PiecePrices): PieceCount {
  if (prices[6] != null) return 6;
  if (prices[4] != null) return 4;
  const keys = (Object.keys(prices) as unknown as PieceCount[])
    .map(Number)
    .filter((n) => prices[n as PieceCount] != null) as PieceCount[];
  return keys[0] ?? 4;
}

export function minPriceOf(dish: Dish): number {
  const kind = dish.kind;
  switch (kind.type) {
    case "simple":
      return charged(kind.priceQar, kind.saleQar);
    case "spicy-toggle":
      return Math.min(
        charged(kind.mildQar, kind.mildSaleQar),
        charged(kind.spicyQar, kind.spicySaleQar),
      );
    case "sauce-price":
      return Math.min(
        ...kind.sauces.map((s) => charged(s.priceQar, s.saleQar)),
      );
    case "roll": {
      const all = kind.proteins.flatMap((p) =>
        (Object.keys(p.prices) as unknown as PieceCount[]).map((n) =>
          charged(p.prices[n] ?? 0, p.saleQar?.[String(n)]),
        ),
      );
      return Math.min(...all);
    }
    case "deal-box":
    case "party-box":
      return charged(kind.priceQar, kind.saleQar);
    case "size-price":
      return Math.min(...kind.sizes.map((s) => charged(s.priceQar, s.saleQar)));
    case "addons":
      return charged(kind.priceQar, kind.saleQar);
  }
}

export function defaultSelection(dish: Dish): Selection {
  const kind = dish.kind;
  const withDip = (sel: Selection): Selection => {
    if (dish.freeDips?.[0] && !sel.dip) sel.dip = dish.freeDips[0].id;
    return sel;
  };
  switch (kind.type) {
    case "simple":
      return withDip({});
    case "spicy-toggle":
      return withDip({ spicy: false });
    case "sauce-price":
      return withDip({ sauce: kind.sauces[0]?.id });
    case "roll": {
      const protein = kind.proteins[0];
      return withDip({
        protein: protein.id,
        pieces: preferredPieces(protein.prices),
        topping: kind.topping?.options[0]?.id,
        style:
          kind.style?.options.find(
            (o) => o.id === "not-spicy" || o.id === "regular",
          )?.id ?? kind.style?.options[0]?.id,
      });
    }
    case "deal-box":
      return withDip({
        starter: kind.starters[0]?.id,
        sushi: kind.sushi[0]?.id,
      });
    case "party-box":
      return withDip({ starters: [] });
    case "size-price":
      return withDip({
        size: kind.sizes[0]?.id,
        flavor: kind.flavors?.options[0]?.id,
      });
    case "addons": {
      const sel: Selection = {};
      if (kind.spicyOptional) sel.spicy = false;
      kind.freeChoices?.forEach((g) => {
        const first = g.options[0]?.id;
        if (!first) return;
        if (g.id === "cut") sel.cut = first;
        else if (g.id === "topping") sel.topping = first;
        else if (g.id === "style") sel.style = first;
        else if (g.id === "dip") sel.dip = first;
      });
      return withDip(sel);
    }
  }
}

export function selectionForDiet(dish: Dish, diet: DietFilter): Selection {
  const sel = defaultSelection(dish);
  const kind = dish.kind;
  if (kind.type === "roll") {
    const protein =
      diet === "veg"
        ? kind.proteins.find((p) => p.veg)
        : diet === "seafood"
          ? kind.proteins.find((p) => p.seafood)
          : diet === "spicy"
            ? kind.proteins.find((p) => p.spicy)
            : undefined;
    if (protein) {
      sel.protein = protein.id;
      sel.pieces = preferredPieces(protein.prices);
    }
  }
  if (kind.type === "sauce-price" && diet === "spicy") {
    const spicy = kind.sauces.find((s) => s.spicy);
    if (spicy) sel.sauce = spicy.id;
  }
  if (kind.type === "spicy-toggle" && diet === "spicy") sel.spicy = true;
  if (kind.type === "addons" && kind.spicyOptional && diet === "spicy")
    sel.spicy = true;
  return sel;
}

function countedChoiceNames(
  ids: string[],
  choices: { id: string; name: string; nameAr?: string }[],
  lang: Lang,
): string {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  const names: string[] = [];
  for (const [id, n] of counts) {
    const choice = choices.find((item) => item.id === id);
    if (!choice) continue;
    const name = pickName(choice, lang);
    names.push(n > 1 ? `${name} × ${n}` : name);
  }
  return names.join(lang === "ar" ? "، " : ", ");
}

export function hasPriceRange(dish: Dish): boolean {
  const kind = dish.kind;
  switch (kind.type) {
    case "simple":
    case "deal-box":
    case "party-box":
      return Boolean(dish.extras?.length);
    case "spicy-toggle":
      return kind.mildQar !== kind.spicyQar;
    case "sauce-price":
      return new Set(kind.sauces.map((s) => s.priceQar)).size > 1;
    case "roll":
      return true;
    case "size-price":
      return new Set(kind.sizes.map((s) => s.priceQar)).size > 1;
    case "addons":
      return true;
  }
}

export function selectionLabel(
  dish: Pick<Dish, "kind" | "freeDips" | "extras">,
  sel: Selection,
  lang: Lang,
  t: Copy,
): string {
  const bits: string[] = [];
  const kind = dish.kind;

  if (kind.type === "roll") {
    const protein = kind.proteins.find((p) => p.id === sel.protein);
    if (protein && kind.proteins.length > 1) bits.push(pickName(protein, lang));
    if (sel.pieces) bits.push(`${sel.pieces} ${t.pcs}`);
    if (kind.topping) {
      const text = formatChoiceGroupSelection(kind.topping, sel.topping, lang);
      if (text) bits.push(text);
    }
    if (kind.style) {
      const text = formatChoiceGroupSelection(kind.style, sel.style, lang);
      if (text) bits.push(text);
    }
  }

  if (kind.type === "sauce-price") {
    const sauce = kind.sauces.find((s) => s.id === sel.sauce);
    if (sauce) bits.push(pickName(sauce, lang));
  }

  if (kind.type === "spicy-toggle") {
    bits.push(sel.spicy ? t.spicy : t.regular);
  }

  if (kind.type === "size-price") {
    if (kind.flavors) {
      const text = formatChoiceGroupSelection(kind.flavors, sel.flavor, lang);
      if (text) bits.push(text);
    }
    const size = kind.sizes.find((s) => s.id === sel.size);
    if (size) bits.push(pickName(size, lang));
  }

  if (kind.type === "deal-box") {
    const st = kind.starters.find((o) => o.id === sel.starter);
    const su = kind.sushi.find((o) => o.id === sel.sushi);
    if (st) bits.push(pickName(st, lang));
    if (su) bits.push(pickName(su, lang));
  }

  if (kind.type === "party-box" && sel.starters?.length) {
    const names = countedChoiceNames(sel.starters, kind.starters, lang);
    if (names) bits.push(names);
  }

  if (kind.type === "addons") {
    if (kind.spicyOptional) bits.push(sel.spicy ? t.spicy : t.regular);
    if (kind.includedPicks && sel.picks?.length) {
      const names = countedChoiceNames(
        sel.picks,
        kind.includedPicks.options,
        lang,
      );
      if (names) bits.push(names);
    }
    kind.freeChoices?.forEach((g) => {
      const text = formatChoiceGroupSelection(g, sel[g.id], lang);
      if (text) bits.push(text);
    });
  }

  const dipIds = selectedChoiceIds(sel.dip);
  if (dipIds.length === 1) {
    const dip = dish.freeDips?.find((d) => d.id === dipIds[0]);
    if (dip) bits.push(`${t.dip}: ${pickName(dip, lang)}`);
  }

  const extraList = kind.type === "addons" ? kind.extras : dish.extras;
  if (sel.extras?.length && extraList) {
    const names = sel.extras
      .map((id) => extraList.find((e) => e.id === id))
      .filter((extra): extra is Extra => Boolean(extra))
      .map((extra) => pickName(extra, lang));
    if (names.length) bits.push(names.join(lang === "ar" ? "، " : ", "));
  }

  return bits.join(" · ");
}

/** Whose photo is shown: the chosen roll style's or protein's, else the dish's own. */
function photoOf(
  dish: Dish,
  sel: Selection,
): { image: string; optionsImage?: string } {
  if (dish.kind.type === "roll") {
    const styleId = selectedChoiceIds(sel.style)[0];
    const style = dish.kind.style?.options.find((o) => o.id === styleId);
    const protein = dish.kind.proteins.find((p) => p.id === sel.protein);
    for (const o of [style, protein])
      if (o?.image) return { image: o.image, optionsImage: o.optionsImage };
  }
  return dish;
}

/** The card photo (9:16 where one exists). */
export function imageFor(dish: Dish, sel: Selection): string {
  return photoOf(dish, sel).image;
}

/** The options-sheet and viewer photo: the full original or an uploaded options photo, else the card photo. */
export function sheetImageFor(dish: Dish, sel: Selection): string {
  const photo = photoOf(dish, sel);
  return photo.optionsImage ?? photo.image;
}

/** object-position for a photo: the dish's focal point applies to its own card photo only. */
export function photoPosition(dish: Dish, photo: string): string | undefined {
  const f = dish.imageFocus;
  return f && photo === dish.image ? `${f.x}% ${f.y}%` : undefined;
}

export function isSelectionComplete(dish: Dish, sel: Selection): boolean {
  const kind = dish.kind;
  // A saved selection may name options the CMS has since removed.
  const has = (options: { id: string }[] | undefined, id: string | undefined) =>
    !id || Boolean(options?.some((o) => o.id === id));
  const extras = kind.type === "addons" ? kind.extras : dish.extras;
  if (sel.extras?.some((id) => !has(extras, id))) return false;
  const addonsDipGroup =
    kind.type === "addons"
      ? kind.freeChoices?.find((g) => g.id === "dip")
      : undefined;
  if (!addonsDipGroup) {
    const dipIds = selectedChoiceIds(sel.dip);
    if (dipIds.length > 1) return false;
    if (dipIds.length === 1 && !dish.freeDips?.some((d) => d.id === dipIds[0]))
      return false;
  }
  if (kind.type === "sauce-price" && !has(kind.sauces, sel.sauce)) return false;
  if (
    kind.type === "deal-box" &&
    (!has(kind.starters, sel.starter) || !has(kind.sushi, sel.sushi))
  )
    return false;
  if (
    kind.type === "party-box" &&
    sel.starters?.some((id) => !has(kind.starters, id))
  )
    return false;
  if (kind.type === "size-price" && !has(kind.sizes, sel.size)) return false;
  if (
    kind.type === "size-price" &&
    kind.flavors &&
    !isChoiceGroupSelectionValid(kind.flavors, sel.flavor)
  )
    return false;
  if (
    kind.type === "roll" &&
    kind.topping &&
    !isChoiceGroupSelectionValid(kind.topping, sel.topping)
  )
    return false;
  if (
    kind.type === "roll" &&
    kind.style &&
    !isChoiceGroupSelectionValid(kind.style, sel.style)
  )
    return false;
  if (
    kind.type === "addons" &&
    kind.freeChoices?.some((g) => !isChoiceGroupSelectionValid(g, sel[g.id]))
  )
    return false;
  if (kind.type === "sauce-price" && !sel.sauce) return false;
  if (kind.type === "roll") {
    if (!sel.protein || !sel.pieces) return false;
    const protein = kind.proteins.find((p) => p.id === sel.protein);
    if (!protein || protein.prices[sel.pieces] == null) return false;
  }
  if (kind.type === "deal-box" && (!sel.starter || !sel.sushi)) return false;
  if (kind.type === "party-box") {
    const n = sel.starters?.length ?? 0;
    if (n < kind.starterMin || n > kind.starterMax) return false;
  }
  if (kind.type === "size-price" && !sel.size) return false;
  if (kind.type === "addons" && kind.includedPicks) {
    const ids = sel.picks ?? [];
    const allowed = new Set(
      kind.includedPicks.options.map((option) => option.id),
    );
    if (ids.some((id) => !allowed.has(id))) return false;
    if (
      ids.length < kind.includedPicks.min ||
      ids.length > kind.includedPicks.max
    )
      return false;
  }
  if (dish.freeDips?.length && selectedChoiceIds(sel.dip).length !== 1)
    return false;
  return true;
}

function serializeChoice(
  prefix: string,
  value: ChoiceValue | undefined,
): string | null {
  const ids = selectedChoiceIds(value).sort();
  return ids.length ? `${prefix}:${ids.join(",")}` : null;
}

function parseChoice(raw: string): ChoiceValue | undefined {
  return normalizeChoiceValue(raw.split(",").filter(Boolean));
}

export function serializeSelection(sel: Selection): string {
  const parts: string[] = [];
  if (sel.protein) parts.push(`p:${sel.protein}`);
  if (sel.pieces) parts.push(`n:${sel.pieces}`);
  if (sel.sauce) parts.push(`s:${sel.sauce}`);
  if (sel.spicy) parts.push("spicy");
  if (sel.size) parts.push(`sz:${sel.size}`);
  const flavor = serializeChoice("f", sel.flavor);
  if (flavor) parts.push(flavor);
  if (sel.starter) parts.push(`st:${sel.starter}`);
  if (sel.sushi) parts.push(`su:${sel.sushi}`);
  if (sel.starters?.length)
    parts.push(`sts:${[...sel.starters].sort().join(",")}`);
  if (sel.extras?.length) parts.push(`x:${[...sel.extras].sort().join(",")}`);
  if (sel.picks?.length) parts.push(`pk:${[...sel.picks].sort().join(",")}`);
  const topping = serializeChoice("t", sel.topping);
  if (topping) parts.push(topping);
  const style = serializeChoice("styl", sel.style);
  if (style) parts.push(style);
  const cut = serializeChoice("c", sel.cut);
  if (cut) parts.push(cut);
  const dip = serializeChoice("d", sel.dip);
  if (dip) parts.push(dip);
  return parts.join("|");
}

export function parseSelection(raw: string): Selection {
  const sel: Selection = {};
  if (!raw) return sel;
  for (const part of raw.split("|")) {
    if (part === "spicy") sel.spicy = true;
    else if (part.startsWith("p:")) sel.protein = part.slice(2);
    else if (part.startsWith("n:"))
      sel.pieces = Number(part.slice(2)) as PieceCount;
    else if (part.startsWith("s:")) sel.sauce = part.slice(2);
    else if (part.startsWith("sz:")) sel.size = part.slice(3);
    else if (part.startsWith("f:")) sel.flavor = parseChoice(part.slice(2));
    else if (part.startsWith("st:")) sel.starter = part.slice(3);
    else if (part.startsWith("su:")) sel.sushi = part.slice(3);
    else if (part.startsWith("sts:"))
      sel.starters = part.slice(4).split(",").filter(Boolean);
    else if (part.startsWith("x:"))
      sel.extras = part.slice(2).split(",").filter(Boolean);
    else if (part.startsWith("pk:"))
      sel.picks = part.slice(3).split(",").filter(Boolean);
    else if (part.startsWith("t:")) sel.topping = parseChoice(part.slice(2));
    else if (part.startsWith("styl:")) sel.style = parseChoice(part.slice(5));
    else if (part.startsWith("c:")) sel.cut = parseChoice(part.slice(2));
    else if (part.startsWith("d:")) sel.dip = parseChoice(part.slice(2));
  }
  return sel;
}

export function dishIsVeg(dish: Dish, sel?: Selection): boolean {
  if (dish.kind.type === "roll" && sel?.protein) {
    const protein = dish.kind.proteins.find((p) => p.id === sel.protein);
    if (protein) return Boolean(protein.veg);
  }
  return dish.tags.includes("veg");
}

export function dishIsSpicy(dish: Dish, sel?: Selection): boolean {
  if (sel?.spicy) return true;
  if (dish.kind.type === "sauce-price" && sel?.sauce) {
    return Boolean(dish.kind.sauces.find((s) => s.id === sel.sauce)?.spicy);
  }
  if (dish.kind.type === "roll" && sel?.protein) {
    const protein = dish.kind.proteins.find((p) => p.id === sel.protein);
    if (protein?.spicy) return true;
  }
  return dish.tags.includes("spicy");
}

export function dishIsSeafood(dish: Dish, sel?: Selection): boolean {
  if (dish.kind.type === "roll" && sel?.protein) {
    const protein = dish.kind.proteins.find((p) => p.id === sel.protein);
    if (protein) return Boolean(protein.seafood);
  }
  return dish.tags.includes("seafood");
}
