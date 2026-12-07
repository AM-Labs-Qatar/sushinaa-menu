import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { rmSync } from "node:fs";
import { assertDatabaseAllowed, guardProblems } from "../src/cms/env-guard";
import { isProductionDeployment, LIVE_DATABASE_HOST } from "../src/lib/deploy-env";

const live = `libsql://${LIVE_DATABASE_HOST}`;

test("report and enforce agree on what is safe", () => {
  assert.deepEqual(
    guardProblems({
      production: true,
      databaseUrl: live,
      paymentProvider: undefined,
      marker: null,
    }),
    [],
  );
  assert.deepEqual(
    guardProblems({
      production: true,
      databaseUrl: "file:./data/menu.db",
      paymentProvider: "mock",
      marker: null,
    }),
    [
      "Production must use the live database hostname.",
      "Production must not use a mock payment provider.",
    ],
  );
  assert.deepEqual(
    guardProblems({
      production: false,
      databaseUrl: live,
      paymentProvider: "mock",
      marker: "development",
    }),
    ["Non-production must not use the live database hostname."],
  );
  assert.deepEqual(
    guardProblems({
      production: false,
      databaseUrl: "libsql://sushinaa-cms-dev.aws-ap-south-1.turso.io",
      paymentProvider: "mock",
      marker: "development",
    }),
    [],
  );
  assert.deepEqual(
    guardProblems({
      production: false,
      databaseUrl: "file:/tmp/menu.db",
      paymentProvider: undefined,
      marker: null,
    }),
    ["Non-production must have the development marker."],
  );
});

function boot(mode: string) {
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-guard-"));
  return spawnSync(
    "npx",
    [
      "tsx",
      "--eval",
      "import { initDb } from './src/cms/db.ts'; initDb().then(() => process.exit(0), (error) => { process.stderr.write(String(error) + '\\n'); process.exit(1); });",
    ],
    {
      encoding: "utf8",
      cwd: process.cwd(),
      env: {
        ...process.env,
        CMS_ENV_GUARD: mode,
        CMS_DATABASE_URL: `file:${dir}/menu.db`,
        CMS_DATABASE_AUTH_TOKEN: "",
        VERCEL: "",
        VERCEL_ENV: "",
        PAYMENT_PROVIDER: "",
      },
    },
  );
}

test("VERCEL_ENV=production with APP_ENV=dev keeps the dev database, noindex, and mock pay", async () => {
  const previous = {
    VERCEL: process.env.VERCEL,
    VERCEL_ENV: process.env.VERCEL_ENV,
    APP_ENV: process.env.APP_ENV,
    CMS_ENV_GUARD: process.env.CMS_ENV_GUARD,
    CMS_DATABASE_URL: process.env.CMS_DATABASE_URL,
    CMS_DATABASE_AUTH_TOKEN: process.env.CMS_DATABASE_AUTH_TOKEN,
    PAYMENT_PROVIDER: process.env.PAYMENT_PROVIDER,
  };
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-app-env-"));
  const client = createClient({ url: `file:${dir}/menu.db` });
  try {
    await client.execute(
      "CREATE TABLE env_marker (id INTEGER PRIMARY KEY CHECK (id = 1), environment TEXT NOT NULL)",
    );
    await client.execute("INSERT INTO env_marker (id, environment) VALUES (1, 'development')");
    process.env.VERCEL = "1";
    process.env.VERCEL_ENV = "production";
    process.env.APP_ENV = "dev";
    process.env.CMS_ENV_GUARD = "enforce";
    process.env.CMS_DATABASE_URL = "libsql://sushinaa-cms-dev.aws-ap-south-1.turso.io";
    process.env.CMS_DATABASE_AUTH_TOKEN = "";
    process.env.PAYMENT_PROVIDER = "mock";

    assert.equal(isProductionDeployment(), false);
    await assertDatabaseAllowed(client);

    const robots = (await import("../src/app/robots")).default;
    assert.deepEqual(await robots(), { rules: { userAgent: "*", disallow: "/" } });

    const route = (await import("../src/app/api/orders/[id]/mock-pay/route")).default;
    const response = await route.POST(
      new Request("http://localhost/api/orders/x/mock-pay", { method: "POST" }),
      { params: Promise.resolve({ id: "x" }) },
    );
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { code: "FORBIDDEN" });
  } finally {
    client.close();
    rmSync(dir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("initDb logs and continues in report mode, and refuses in enforce mode", () => {
  const report = boot("report");
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stderr, /cms-env-guard report: Non-production must have the development marker/);

  const enforce = boot("enforce");
  assert.notEqual(enforce.status, 0);
  assert.match(enforce.stderr, /cms-env-guard: Non-production must have the development marker/);
});
