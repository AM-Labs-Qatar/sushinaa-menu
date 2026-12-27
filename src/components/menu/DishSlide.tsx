"use client";

import { memo } from "react";
import Image from "next/image";
import type { DietFilter, Dish } from "@/catalog/menu";
import { useLocale } from "@/i18n/locale";
import {
  dishDescription,
  pickName,
  sectionName as categoryName,
  type Lang,
} from "@/i18n/localize";
import { formatQar as money } from "@/lib/money";
import { useMenu } from "@/cms/context";
import {
  hasPriceRange,
  imageFor,
  photoPosition,
  selectionForDiet,
  shownPrice,
} from "@/ordering/price";
import type { Copy } from "@/i18n/copy";
import { DietTags } from "./DietTags";
import { PriceShown, priceSpoken } from "./PriceShown";
import { buttonClass, type ButtonVariant } from "@/components/ui/Button";

/**
 * The responsive sizes for a feed photo. The pre-warm in MenuFeed must use
 * the same value, so it warms the exact variant this slide requests.
 */
export const FEED_PHOTO_SIZES = "(max-width: 430px) 100vw, 430px";

type Props = {
  dish: Dish;
  diet?: DietFilter;
  active?: boolean;
  eager?: boolean;
  marked?: boolean;
  inert?: boolean;
  cta?: ButtonVariant;
  onOpen: (dish: Dish) => void;
};

export const DishSlide = memo(function DishSlide({
  dish,
  diet = "all",
  active = false,
  eager = false,
  marked = false,
  inert = false,
  cta = "primary",
  onOpen,
}: Props) {
  const { lang, t } = useLocale();
  const menu = useMenu();
  const formatQar = (n: number, l: Lang) => money(n, l, menu.settings);
  const sectionName = (id: string, l: Lang) =>
    categoryName(id, l, menu.categories);
  const featured = menu.categories.find((c) => c.id === dish.section)?.featured;
  const sel = selectionForDiet(dish, diet);
  const from = hasPriceRange(dish);
  const price = shownPrice(dish, sel);
  const photo = imageFor(dish, sel);
  const title = pickName(dish, lang);
  const description = dishDescription(dish, lang);
  const portrait = photo.startsWith("/dishes/portrait/");
  const patterned = photo.startsWith("/brand/");
  const showPhoto = eager || patterned;
  const hint = hintFor(dish, sel, t);
  const spoken = priceSpoken(
    price,
    lang,
    (n) => formatQar(n, lang),
    from ? t.from : undefined,
  );

  return (
    <article
      className={`slide${portrait ? " slide-portrait" : ""}${active ? " is-active" : ""}${eager ? " is-near" : ""}`}
      id={marked ? `dish-${dish.id}` : undefined}
      data-section={dish.section}
      inert={inert}
      aria-label={`${title}, ${spoken}. ${t.tapForDetails}`}
    >
      <button
        type="button"
        className="slide-hit"
        onClick={() => onOpen(dish)}
        aria-label={t.openDetails(title)}
      >
        {patterned ? (
          <div
            className="dish-photo dish-photo-pattern"
            style={{ backgroundImage: `url(${photo})` }}
            aria-hidden="true"
          />
        ) : showPhoto ? (
          <Image
            src={photo}
            alt={
              (lang === "ar" ? dish.imageAltAr : dish.imageAlt) ||
              `${title}. ${description}`
            }
            fill
            sizes={FEED_PHOTO_SIZES}
            preload={active}
            loading="eager"
            fetchPriority={active ? "high" : "low"}
            draggable={false}
            className="dish-photo"
            style={{ objectPosition: photoPosition(dish, photo) }}
          />
        ) : (
          <div className="dish-photo-ph" aria-hidden="true" />
        )}
        <div className="scrim" />

        <div className="slide-copy">
          <p
            className={
              featured ? "section-label section-label-new" : "section-label"
            }
          >
            {featured ? t.newOnMenu : sectionName(dish.section, lang)}
          </p>
          <div className="title-row">
            <h2 className="dish-name">{title}</h2>
            <p className="dish-price">
              <PriceShown price={price} from={from ? t.from : undefined} />
            </p>
          </div>
          <DietTags tags={dish.tags} />
          <p className="dish-desc dish-desc-feed">{description}</p>
          {hint ? <p className="tap-hint">{hint}</p> : null}
          <span className={buttonClass(cta, "slide", "slide-cta")}>
            {t.addToOrder}
          </span>
        </div>
      </button>
    </article>
  );
});

function hintFor(
  dish: Dish,
  sel: { pieces?: number; sauce?: string },
  t: Copy,
): string | null {
  const kind = dish.kind;
  if (kind.type === "roll") {
    const n = kind.proteins[0]
      ? Object.keys(kind.proteins[0].prices).length
      : 0;
    const proteins = kind.proteins.length;
    if (proteins > 1) return t.proteinPieces;
    if (n > 1)
      return t.piecesHint(Object.keys(kind.proteins[0].prices).join(" / "));
  }
  if (kind.type === "sauce-price") return t.sauceChanges;
  if (kind.type === "spicy-toggle") return t.spicyOrRegular;
  if (kind.type === "deal-box") return t.pickStarterSushi;
  if (kind.type === "party-box") return t.pickStarter;
  if (kind.type === "addons" && kind.includedPicks) return t.pickTwoSauces;
  if (kind.type === "addons") return t.addonsAvailable;
  if (kind.type === "size-price") return t.sizeFlavour;
  if (sel.sauce) return sel.sauce;
  return null;
}
