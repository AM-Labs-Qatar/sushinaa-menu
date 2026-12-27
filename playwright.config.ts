import { defineConfig } from "@playwright/test";
import { randomUUID } from "node:crypto";

// A throwaway admin account for this run. Workers inherit process.env, so the
// specs (via tests/browser/admin.ts) and the server below share the values.
process.env.CMS_ADMIN_USERNAME ||= "e2e-admin";
process.env.CMS_ADMIN_PASSWORD ||= randomUUID();
// Printing specs open the SQLite file directly. Never inherit a remote URL.
if (!process.env.CMS_DATABASE_URL?.startsWith("file:")) {
  process.env.CMS_DATABASE_URL = "file:./data/menu.db";
}
process.env.CMS_DATABASE_AUTH_TOKEN = "";
// Set CMS_TEST_URL (and the CMS_ADMIN_* values it uses) to test a server you started.
const external = process.env.CMS_TEST_URL;
// Set CMS_TEST_PORT to run a shard on its own port (e.g. parallel local shards).
const port = Number(process.env.CMS_TEST_PORT ?? 3006);
// Browse-mode specs (the menu.* host) need a second server with STOREFRONT_MODE=menu.
// Set CMS_TEST_MENU_URL with CMS_TEST_URL to point them at your own; otherwise they skip.
const menuPort = Number(process.env.CMS_TEST_MENU_PORT ?? port + 1);
process.env.CMS_TEST_MENU_URL ||= external
  ? ""
  : `http://localhost:${menuPort}`;

export default defineConfig({
  testDir: "./tests/browser",
  workers: 1,
  use: {
    baseURL: external || `http://localhost:${port}`,
    trace: "retain-on-failure",
    actionTimeout: 10000,
  },
  timeout: 60000,
  // Serves the last `npm run build`.
  webServer: external
    ? undefined
    : [
        {
          // Local re-runs: wipe stale fake-clock orders. CI seeds a fresh DB each job —
          // skip wipe there so node:sqlite never touches the same file as @libsql.
          command: `${process.env.CI ? "" : "node ./tests/browser/wipe-e2e-db.cjs && "}node --require ./tests/browser/server-clock.cjs node_modules/next/dist/bin/next start -p ${port}`,
          url: `http://localhost:${port}`,
          reuseExistingServer: false,
          env: {
            CMS_ADMIN_USERNAME: process.env.CMS_ADMIN_USERNAME,
            CMS_ADMIN_PASSWORD: process.env.CMS_ADMIN_PASSWORD,
            // E2E places pickup orders on localhost (no order. host).
            STOREFRONT_MODE: "pickup",
            CMS_DATABASE_URL: process.env.CMS_DATABASE_URL!,
            CMS_DATABASE_AUTH_TOKEN: "",
          },
        },
        {
          // Starts after the pickup server above, so the DB is already prepared. It only reads the menu.
          command: `node node_modules/next/dist/bin/next start -p ${menuPort}`,
          url: process.env.CMS_TEST_MENU_URL,
          reuseExistingServer: false,
          env: {
            STOREFRONT_MODE: "menu",
            CMS_DATABASE_URL: process.env.CMS_DATABASE_URL!,
            CMS_DATABASE_AUTH_TOKEN: "",
          },
        },
      ],
});
