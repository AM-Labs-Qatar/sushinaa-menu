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

export type LoyaltyPreviewData = {
  menu: MenuData;
  logo: string;
  currency: { currencyEn: string; currencyAr: string };
  cart: PreviewDish[];
  rewards: PreviewDish[];
};

const CART_IDS = ["philadelphia-roll", "sushinaa-burger"] as const;
const REWARD_IDS = ["cheese-roll", "avocado-roll", "philadelphia-roll", "tempura-roll"] as const;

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

export async function loadLoyaltyPreview(): Promise<LoyaltyPreviewData> {
  const { menu } = await getMenu();
  const published = publicMenu(menu, "pickup");
  return {
    menu: published,
    logo: published.settings.logo,
    currency: {
      currencyEn: published.settings.currencyEn,
      currencyAr: published.settings.currencyAr,
    },
    cart: pickDishes(published, CART_IDS),
    rewards: pickDishes(published, REWARD_IDS),
  };
}
