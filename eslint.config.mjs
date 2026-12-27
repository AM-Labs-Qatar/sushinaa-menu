import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const LIBSQL_PATH = {
  name: "@libsql/client",
  message:
    "Use @/cms/db and @/cms/sql instead of importing @libsql/client directly.",
};

const SENTRY_PATTERN = {
  group: ["@sentry/*"],
  message:
    "Import observability helpers from @/observability/*, not @sentry/* directly.",
};

const ORDERING_VENDOR_PATTERN = {
  group: ["@/ordering/vendors/*", "**/ordering/vendors/*"],
  message:
    "Access payment providers through @/ordering/payment-gateway/* only.",
};

const ORDERING_REL_VENDOR_PATTERN = {
  group: ["./vendors/*", "../vendors/*", "**/vendors/*"],
  message:
    "Access payment providers through @/ordering/payment-gateway/* only.",
};

const INITIAL_MENU_PATTERN = {
  group: ["*initial-menu.json*"],
  message: "data/initial-menu.json is seed-only, never a runtime fallback.",
};

const DISPLAY_PRICE_PATHS = [
  {
    name: "@/ordering/price",
    importNames: ["shownPrice", "shownLeaf"],
    message:
      "Money code must use unitPrice, not display strike helpers (shownPrice/shownLeaf).",
  },
  {
    name: "./price",
    importNames: ["shownPrice", "shownLeaf"],
    message:
      "Money code must use unitPrice, not display strike helpers (shownPrice/shownLeaf).",
  },
  {
    name: "../price",
    importNames: ["shownPrice", "shownLeaf"],
    message:
      "Money code must use unitPrice, not display strike helpers (shownPrice/shownLeaf).",
  },
];

const MONEY_FILES = [
  "src/ordering/checkout/**/*.{ts,tsx}",
  "src/ordering/cart.tsx",
  "src/ordering/orders.ts",
  "src/ordering/order-edits.ts",
  "src/ordering/payments.ts",
  "src/ordering/coupons/**/*.{ts,tsx}",
  "src/ordering/staff-create/**/*.{ts,tsx}",
];

const eslintConfig = defineConfig([
  // A disable comment that no longer suppresses anything fails lint.
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-console": ["error", { allow: ["warn", "error"] }],
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "MemberExpression[object.object.name='process'][object.property.name='env'][property.name=/^TURSO_/]",
          message:
            "App code reads CMS_DATABASE_URL / CMS_DATABASE_AUTH_TOKEN, never TURSO_*.",
        },
      ],
    },
  },
  // Disjoint partitions for no-restricted-imports so ESLint flat config never overwrites rules.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: [
      "src/observability/vendors/sentry/**",
      "src/cms/db.ts",
      "src/cms/sql.ts",
      "src/ordering/**",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [LIBSQL_PATH],
          patterns: [
            SENTRY_PATTERN,
            ORDERING_VENDOR_PATTERN,
            INITIAL_MENU_PATTERN,
          ],
        },
      ],
    },
  },
  {
    files: ["src/observability/vendors/sentry/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [LIBSQL_PATH],
          patterns: [ORDERING_VENDOR_PATTERN, INITIAL_MENU_PATTERN],
        },
      ],
    },
  },
  {
    files: ["src/cms/db.ts", "src/cms/sql.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            SENTRY_PATTERN,
            ORDERING_VENDOR_PATTERN,
            INITIAL_MENU_PATTERN,
          ],
        },
      ],
    },
  },
  {
    files: ["src/ordering/**/*.{ts,tsx}"],
    ignores: [
      "src/ordering/payment-gateway/resolve.ts",
      "src/ordering/vendors/**",
      ...MONEY_FILES,
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [LIBSQL_PATH],
          patterns: [
            SENTRY_PATTERN,
            ORDERING_VENDOR_PATTERN,
            ORDERING_REL_VENDOR_PATTERN,
            INITIAL_MENU_PATTERN,
          ],
        },
      ],
    },
  },
  {
    files: [
      "src/ordering/payment-gateway/resolve.ts",
      "src/ordering/vendors/**/*.{ts,tsx}",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [LIBSQL_PATH],
          patterns: [SENTRY_PATTERN, INITIAL_MENU_PATTERN],
        },
      ],
    },
  },
  {
    files: MONEY_FILES,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [LIBSQL_PATH, ...DISPLAY_PRICE_PATHS],
          patterns: [
            SENTRY_PATTERN,
            ORDERING_VENDOR_PATTERN,
            ORDERING_REL_VENDOR_PATTERN,
            INITIAL_MENU_PATTERN,
          ],
        },
      ],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"]),
]);

export default eslintConfig;
