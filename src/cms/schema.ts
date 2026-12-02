import { branchListSchema, defaultBranchSettings } from "@/branches/schema";
import { saleIsLower } from "@/cms/sale-price";
import { z } from "zod";
const text = z.string().max(10000);
const name = z.string().trim().min(1, "Name is required").max(200);
const id = z
  .string()
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9 -]{0,99}$/,
    "Use letters, numbers, spaces or hyphens",
  );
const price = z
  .number()
  .finite()
  .min(0)
  .max(100000)
  .refine(
    (n) => Math.abs(n * 100 - Math.round(n * 100)) < 0.00001,
    "Use at most two decimal places",
  );
const sale = price.optional();
const image = z
  .string()
  .max(500)
  .regex(
    /^\/(?:dishes|brand|api\/media)\/[a-zA-Z0-9._/-]+$/,
    "Choose an existing image or upload a photo",
  )
  .refine((s) => !s.includes(".."));
const named = { id, name, nameAr: text.optional() };
const choice = z
  .object({
    ...named,
    image: image.optional(),
    optionsImage: image.optional(),
    spicy: z.boolean().optional(),
    veg: z.boolean().optional(),
    exclusive: z.boolean().optional(),
  })
  .strict();
/** Base price + optional sale. Sale must be strictly lower; customers pay the sale. */
function priced<T extends z.ZodRawShape>(
  shape: T,
  pairs: readonly (readonly [string, string])[],
) {
  return z
    .object(shape)
    .strict()
    .superRefine((value, ctx) => {
      const row = value as Record<string, unknown>;
      for (const [baseKey, saleKey] of pairs) {
        const saleAmount = row[saleKey];
        const base = row[baseKey];
        if (saleAmount == null) continue;
        if (
          typeof saleAmount !== "number" ||
          typeof base !== "number" ||
          !saleIsLower(saleAmount, base)
        ) {
          ctx.addIssue({
            code: "custom",
            path: [saleKey],
            message: "Sale price must be lower than the base price",
          });
        }
      }
    });
}
const extra = priced({ ...named, priceQar: price, saleQar: sale }, [
  ["priceQar", "saleQar"],
]);
const unique = <T extends { id: string }>(a: T[]) =>
  new Set(a.map((x) => x.id)).size === a.length;
const choices = z
  .array(choice)
  .min(1)
  .max(100)
  .refine(unique, "Option IDs must be unique");
const extras = z
  .array(extra)
  .max(100)
  .refine(unique, "Extra IDs must be unique");
const group = z.object({ ...named, multiple: z.boolean().optional(), options: choices }).strict();
const prices = z
  .record(z.string().regex(/^(4|6|8|12|24)$/), price)
  .refine((v) => Object.keys(v).length > 0, "Add a portion price");
const protein = z
  .object({
    ...named,
    image: image.optional(),
    optionsImage: image.optional(),
    spicy: z.boolean().optional(),
    veg: z.boolean().optional(),
    seafood: z.boolean().optional(),
    prices,
    saleQar: z
      .record(z.string().regex(/^(4|6|8|12|24)$/), price)
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const sales = value.saleQar;
    if (!sales) return;
    for (const [key, amount] of Object.entries(sales)) {
      const base = value.prices[key as keyof typeof value.prices];
      if (base == null || !saleIsLower(amount, base)) {
        ctx.addIssue({
          code: "custom",
          path: ["saleQar", key],
          message: "Sale price must be lower than the base price",
        });
      }
    }
  });
const count = z.number().int().min(0).max(20);
const included = z
  .object({
    name,
    nameAr: text.optional(),
    min: count,
    max: count.min(1),
    options: choices,
  })
  .strict()
  .refine((v) => v.min <= v.max, "Minimum cannot exceed maximum");
const sauceEntry = priced(
  {
    ...named,
    spicy: z.boolean().optional(),
    priceQar: price,
    saleQar: sale,
  },
  [["priceQar", "saleQar"]],
);
const kindSchema = z
  .discriminatedUnion("type", [
    priced(
      { type: z.literal("simple"), priceQar: price, saleQar: sale },
      [["priceQar", "saleQar"]],
    ),
    priced(
      {
        type: z.literal("spicy-toggle"),
        mildQar: price,
        spicyQar: price,
        mildSaleQar: sale,
        spicySaleQar: sale,
      },
      [
        ["mildQar", "mildSaleQar"],
        ["spicyQar", "spicySaleQar"],
      ],
    ),
    z
      .object({
        type: z.literal("sauce-price"),
        sauces: z.array(sauceEntry).min(1).refine(unique),
        freeDips: choices.optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("roll"),
        proteins: z.array(protein).min(1).max(100).refine(unique),
        topping: group.optional(),
        style: group.optional(),
      })
      .strict(),
    priced(
      {
        type: z.literal("deal-box"),
        priceQar: price,
        saleQar: sale,
        starters: choices,
        sushi: choices,
      },
      [["priceQar", "saleQar"]],
    ),
    priced(
      {
        type: z.literal("party-box"),
        priceQar: price,
        saleQar: sale,
        starterMin: count,
        starterMax: count.min(1),
        starters: choices,
      },
      [["priceQar", "saleQar"]],
    ),
    z
      .object({
        type: z.literal("size-price"),
        sizes: z.array(extra).min(1).refine(unique),
        flavors: group.optional(),
      })
      .strict(),
    priced(
      {
        type: z.literal("addons"),
        priceQar: price,
        saleQar: sale,
        extras,
        spicyOptional: z.boolean().optional(),
        freeChoices: z
          .array(
            group.extend({ id: z.enum(["cut", "style", "topping", "dip"]) }),
          )
          .max(4)
          .refine(unique)
          .optional(),
        includedPicks: included.optional(),
      },
      [["priceQar", "saleQar"]],
    ),
  ])
  .refine(
    (k) => k.type !== "party-box" || k.starterMin <= k.starterMax,
    "Minimum starters cannot exceed maximum",
  );
// Where the tall card crop keeps its focus, as percentages of the photo.
const percent = z.number().finite().min(0).max(100);
export const MENU_CHANNELS = ["menu", "pickup"] as const;
export type MenuChannel = (typeof MENU_CHANNELS)[number];
const dishChannelsSchema = z
  .object({
    menu: z.object({ visible: z.boolean() }).strict(),
    pickup: z
      .object({ visible: z.boolean(), available: z.boolean() })
      .strict(),
  })
  .strict();

/**
 * Stable internal product code (legacy POS SKU field; inert catalog data).
 * Brand prefix + dish id: unique, readable, no spaces.
 */
export function defaultPosSku(dishId: string): string {
  return `SU-${dishId.trim().toUpperCase()}`;
}

// Legacy top-level flags are not a second master. Channels win when present;
// otherwise both storefronts are seeded from those flags so a stored menu stays populated.
function normalizeDishChannels(dish: Record<string, unknown>) {
  const legacyVisible =
    typeof dish.visible === "boolean" ? dish.visible : true;
  const legacyAvailable =
    typeof dish.available === "boolean" ? dish.available : true;
  const raw = dish.channels;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    dish.channels = {
      menu: { visible: legacyVisible },
      pickup: { visible: legacyVisible, available: legacyAvailable },
    };
  } else {
    const channels = raw as {
      menu?: { visible?: unknown };
      pickup?: { visible?: unknown; available?: unknown };
    };
    const menuVisible =
      typeof channels.menu?.visible === "boolean"
        ? channels.menu.visible
        : legacyVisible;
    const pickupVisible =
      typeof channels.pickup?.visible === "boolean"
        ? channels.pickup.visible
        : legacyVisible;
    const pickupAvailable =
      typeof channels.pickup?.available === "boolean"
        ? channels.pickup.available
        : legacyAvailable;
    dish.channels = {
      menu: { visible: menuVisible },
      pickup: { visible: pickupVisible, available: pickupAvailable },
    };
  }
  delete dish.visible;
  delete dish.available;
  const id = typeof dish.id === "string" ? dish.id.trim() : "";
  const sku = typeof dish.posSku === "string" ? dish.posSku.trim() : "";
  if (sku) dish.posSku = sku;
  else if (id) dish.posSku = defaultPosSku(id);
  else delete dish.posSku;
}

function normalizeChoiceGroup(rawGroup: unknown, defaultMultiple: boolean) {
  if (!rawGroup || typeof rawGroup !== "object" || Array.isArray(rawGroup)) return;
  const g = rawGroup as { multiple?: unknown; options?: unknown };
  if (g.multiple === undefined && defaultMultiple) g.multiple = true;
  if (g.multiple === true && Array.isArray(g.options)) {
    for (const rawOpt of g.options) {
      if (!rawOpt || typeof rawOpt !== "object" || Array.isArray(rawOpt)) continue;
      const opt = rawOpt as { id?: unknown; exclusive?: unknown };
      if (opt.id === "none" && opt.exclusive === undefined) opt.exclusive = true;
    }
  }
}

/**
 * Default roll topping/filling and addons topping groups to multi-select when not explicitly
 * configured yet, and mark a `"none"` option exclusive in multi-select groups.
 */
function normalizeDishChoiceGroups(dish: Record<string, unknown>) {
  const rawKind = dish.kind;
  if (!rawKind || typeof rawKind !== "object" || Array.isArray(rawKind)) return;
  const kind = rawKind as Record<string, unknown>;
  if (kind.type === "roll") {
    normalizeChoiceGroup(kind.topping, true);
    normalizeChoiceGroup(kind.style, false);
  } else if (kind.type === "size-price") {
    normalizeChoiceGroup(kind.flavors, false);
  } else if (kind.type === "addons" && Array.isArray(kind.freeChoices)) {
    for (const entry of kind.freeChoices) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const groupId = (entry as { id?: unknown }).id;
      normalizeChoiceGroup(entry, groupId === "topping");
    }
  }
}

function normalizeDishInput(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const dish = raw as Record<string, unknown>;
  normalizeDishChannels(dish);
  normalizeDishChoiceGroups(dish);
  return raw;
}

const dishRecordSchema = z
  .object({
    ...named,
    nameAr: text,
    section: id,
    description: text,
    descriptionAr: text.optional(),
    image,
    optionsImage: image.optional(),
    imageFocus: z.object({ x: percent, y: percent }).strict().optional(),
    imageAlt: text,
    imageAltAr: text,
    tags: z
      .array(z.enum(["veg", "spicy", "seafood"]))
      .max(3)
      .refine((v) => new Set(v).size === v.length),
    kind: kindSchema,
    extras: extras.optional(),
    freeDips: choices.optional(),
    piecesNote: text.optional(),
    order: z.number().int().nonnegative(),
    channels: dishChannelsSchema,
    posSku: z.string().trim().min(1).max(100).optional(),
    updatedAt: text.optional(),
  })
  .strict();
export const dishSchema = z.preprocess(normalizeDishInput, dishRecordSchema);
export const categorySchema = z
  .object({
    ...named,
    order: z.number().int().nonnegative(),
    visible: z.boolean(),
    featured: z.boolean(),
  })
  .strict();
const settingsSchema = z
  .object({
    name,
    nameAr: name,
    tagline: text,
    url: z.url().refine((s) => /^https?:\/\//.test(s)),
    whatsappE164: z.string().regex(/^\d{7,15}$/),
    whatsappDisplay: name,
    instagram: z.url().refine((s) => s.startsWith("https://")),
    instagramHandle: name,
    country: name,
    founded: text,
    areas: z.array(name).max(100),
    areasAr: z.array(name).max(100),
    addressLine: text,
    logo: image,
    documentLogo: image,
    currencyEn: name,
    currencyAr: name,
  })
  .strict();
const COPY_KEYS = [
  "langButton",
  "langButtonLabel",
  "brand",
  "whatsapp",
  "tapForDetails",
  "openDetails",
  "skip",
  "viewOrder",
  "addToOrder",
  "added",
  "from",
  "close",
  "closeDetails",
  "closeTicket",
  "clear",
  "total",
  "comment",
  "commentPlaceholder",
  "sendWhatsApp",
  "openingWhatsApp",
  "emptyTicket",
  "yourTicket",
  "noMatch",
  "clearFilters",
  "swipeUp",
  "fewer",
  "more",
  "menu",
  "contact",
  "privacy",
  "terms",
  "backToMenu",
  "filters",
  "category",
  "categoryHint",
  "searchMenu",
  "clearSearch",
  "searchResultsOne",
  "searchResultsOther",
  "dietary",
  "menuFeed",
  "loading",
  "spicy",
  "regular",
  "veg",
  "seafood",
  "all",
  "dip",
  "pcs",
  "proteinPieces",
  "sauceChanges",
  "spicyOrRegular",
  "pickStarterSushi",
  "pickStarter",
  "addonsAvailable",
  "newOnMenu",
  "pickTwoSauces",
  "saucesIncluded",
  "sizeFlavour",
  "or",
  "pick",
  "ofCount",
  "eachOne",
  "itemNumber",
  "contactTitle",
  "contactFrom",
  "contactLead",
  "name",
  "phone",
  "message",
  "enterName",
  "enterPhone",
  "tellMore",
  "thankTitle",
  "thankBody",
  "missingTitle",
  "missingBody",
  "commentWord",
  "privacyTitle",
  "termsTitle",
  "updated",
  "termsUpdated",
  "openOrderZero",
  "openOrderOne",
  "openOrderOther",
  "fewerOf",
  "moreOf",
  "piecesHint",
  "company",
  "menuBlurb",
  "privacyBlurb",
  "termsBlurb",
  "contactBlurb",
  "thankBlurb",
  "missingBlurb",
  "address",
] as const;
const FIELD_KEYS = [
  "Sauce",
  "Heat",
  "Protein",
  "Pieces",
  "Starter",
  "Starters",
  "Sushi",
  "Size",
  "Dip",
  "Flavour",
  "Cut",
  "Style",
  "Filling",
  "Topping",
  "Add-ons",
  "Sauces",
] as const;
const copySchema = z
  .object(Object.fromEntries(COPY_KEYS.map((k) => [k, text])))
  .strict();
const RETIRED_COPY_KEYS = [
  "inOrderZero",
  "inOrderOne",
  "inOrderOther",
  "viewOnlyNotice",
];
const DEFAULT_CATEGORY_HINT: Record<string, string> = {
  en: "Tap here for categories",
  ar: "اضغط هنا للتصنيفات",
};
// Menus saved before Arabic delivery areas existed. Same list as the shipped menu.
const SHIPPED_AREAS_AR = ["داون تاون", "أسباير", "الخور", "سيلين", "نعيجة"];

/** Drop fields the schema no longer stores, so an older database still loads. */
export function normalizeStoredMenu(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const menu = raw as {
    copy?: Record<string, unknown>;
    settings?: Record<string, unknown>;
    dishes?: unknown;
  };
  if (menu.copy && typeof menu.copy === "object") {
    for (const [lang, block] of Object.entries(menu.copy)) {
      if (!block || typeof block !== "object") continue;
      const fields = block as Record<string, unknown>;
      for (const key of RETIRED_COPY_KEYS) delete fields[key];
      if (typeof fields.categoryHint !== "string")
        fields.categoryHint = DEFAULT_CATEGORY_HINT[lang] ?? DEFAULT_CATEGORY_HINT.en;
    }
  }
  if (
    menu.settings &&
    typeof menu.settings === "object" &&
    !Array.isArray(menu.settings.areasAr)
  )
    menu.settings.areasAr = SHIPPED_AREAS_AR;
  if (Array.isArray(menu.dishes)) {
    for (const entry of menu.dishes) {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const dish = entry as Record<string, unknown>;
        normalizeDishChannels(dish);
        normalizeDishChoiceGroups(dish);
      }
    }
  }
  return menu;
}

const menuDocumentSchema = z
  .object({
    schemaVersion: z.literal(1),
    branches: branchListSchema.default(defaultBranchSettings),
    categories: z
      .array(categorySchema)
      .max(100)
      .refine(unique, "Category IDs must be unique"),
    dishes: z
      .array(dishSchema)
      .max(2000)
      .refine(unique, "Dish IDs must be unique"),
    settings: settingsSchema,
    copy: z.object({ en: copySchema, ar: copySchema }).strict(),
    fields: z
      .object(
        Object.fromEntries(
          FIELD_KEYS.map((k) => [k, z.object({ name, nameAr: name }).strict()]),
        ),
      )
      .strict(),
    filters: z
      .array(
        z
          .object({
            id: z.enum(["all", "veg", "spicy", "seafood"]),
            order: z.number().int().nonnegative(),
            visible: z.boolean(),
          })
          .strict(),
      )
      .length(4)
      .refine(unique),
  })
  .strict()
  .superRefine((m, ctx) => {
    const ids = new Set(m.categories.map((c) => c.id));
    m.dishes.forEach((d, i) => {
      if (!ids.has(d.section))
        ctx.addIssue({
          code: "custom",
          path: ["dishes", i, "section"],
          message: "Category does not exist",
        });
    });
    if (new Set(m.categories.map((c) => c.order)).size !== m.categories.length)
      ctx.addIssue({
        code: "custom",
        path: ["categories"],
        message: "Category order must be unique",
      });
    for (const c of m.categories) {
      const ds = m.dishes.filter((d) => d.section === c.id);
      if (new Set(ds.map((d) => d.order)).size !== ds.length)
        ctx.addIssue({
          code: "custom",
          path: ["dishes"],
          message: "Item order must be unique within each category",
        });
    }
    if (!m.filters.find((f) => f.id === "all")?.visible)
      ctx.addIssue({
        code: "custom",
        path: ["filters"],
        message: "Keep the All filter enabled",
      });
  });
/** Parses a stored or seed menu, migrating legacy dish flags into channels. */
export const menuSchema = z.preprocess(
  (raw) => normalizeStoredMenu(raw),
  menuDocumentSchema,
);
export type MenuData = z.infer<typeof menuDocumentSchema>;
export type CmsDish = z.infer<typeof dishSchema>;
export type Category = z.infer<typeof categorySchema>;
export type MenuSnapshot = { revision: number; menu: MenuData };

/** Pickup channel: shown and orderable. Used by admin lists and dashboards. */
export function dishPickupActive(d: CmsDish): boolean {
  return d.channels.pickup.visible && d.channels.pickup.available;
}

export function publicMenu(m: MenuData, channel: MenuChannel): MenuData {
  const categories = m.categories
    .filter((c) => c.visible)
    .sort((a, b) => a.order - b.order);
  return {
    ...m,
    categories,
    dishes: categories.flatMap((c) =>
      m.dishes
        .filter((d) => {
          if (d.section !== c.id) return false;
          if (channel === "menu") return d.channels.menu.visible;
          return dishPickupActive(d);
        })
        .sort((a, b) => a.order - b.order)
        // When an item was last edited is for the admin only.
        .map((d) => {
          const shown = { ...d };
          delete shown.updatedAt;
          return shown;
        }),
    ),
  };
}
