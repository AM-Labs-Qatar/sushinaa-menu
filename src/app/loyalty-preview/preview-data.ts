import { getMenu } from "@/cms/repository";
import { publicMenu, type MenuData } from "@/cms/schema";
import { pickName } from "@/i18n/localize";
import { defaultSelection, imageFor, unitPrice } from "@/ordering/price";
import type { Dish } from "@/catalog/menu";

export type PreviewDish = {
  id: string;
  name: string;
  image: string;
  priceQar: number;
  meta: string;
};

export type PreviewCategory = {
  id: string;
  name: string;
};

export type LoyaltyPreviewData = {
  menu: MenuData;
  logo: string;
  brandName: string;
  currency: { currencyEn: string; currencyAr: string };
  cart: PreviewDish[];
  rewards: PreviewDish[];
  catalog: PreviewDish[];
  categories: PreviewCategory[];
};

const CART_IDS = ["philadelphia-roll", "sushinaa-burger"] as const;
const REWARD_IDS = ["cheese-roll", "avocado-roll", "philadelphia-roll", "tempura-roll"] as const;
const CATALOG_LIMIT = 10;

function dishMeta(dish: Dish): string {
  if (dish.kind.type === "roll") {
    const pieces = defaultSelection(dish).pieces;
    return pieces ? `${pieces} pieces` : "Maki roll";
  }
  return "Car collection";
}

function toPreviewDish(dish: Dish): PreviewDish {
  const selection = defaultSelection(dish);
  return {
    id: dish.id,
    name: pickName(dish, "en"),
    image: imageFor(dish, selection),
    priceQar: unitPrice(dish, selection),
    meta: dishMeta(dish),
  };
}

function pickDishes(menu: MenuData, ids: readonly string[]): PreviewDish[] {
  return ids.map((id) => {
    const dish = menu.dishes.find((item) => item.id === id);
    if (!dish) throw new Error(`Preview dish missing from the seeded menu: ${id}`);
    return toPreviewDish(dish);
  });
}

function catalogDishes(menu: MenuData): PreviewDish[] {
  const preferred = [...CART_IDS, ...REWARD_IDS];
  const seen = new Set<string>();
  const ordered: Dish[] = [];
  for (const id of preferred) {
    const dish = menu.dishes.find((item) => item.id === id);
    if (dish && !seen.has(dish.id)) {
      ordered.push(dish);
      seen.add(dish.id);
    }
  }
  for (const dish of menu.dishes) {
    if (ordered.length >= CATALOG_LIMIT) break;
    if (seen.has(dish.id)) continue;
    ordered.push(dish);
    seen.add(dish.id);
  }
  return ordered.map(toPreviewDish);
}

export async function loadLoyaltyPreview(): Promise<LoyaltyPreviewData> {
  const { menu } = await getMenu();
  const published = publicMenu(menu, "pickup");
  const catalog = catalogDishes(published);
  const catalogIds = new Set(catalog.map((dish) => dish.id));
  return {
    menu: published,
    logo: published.settings.logo,
    brandName: published.settings.name,
    currency: {
      currencyEn: published.settings.currencyEn,
      currencyAr: published.settings.currencyAr,
    },
    cart: pickDishes(published, CART_IDS),
    rewards: pickDishes(published, REWARD_IDS),
    catalog,
    categories: published.categories
      .filter((category) => published.dishes.some((dish) => dish.section === category.id && catalogIds.has(dish.id)))
      .map((category) => ({ id: category.id, name: pickName(category, "en") })),
  };
}
