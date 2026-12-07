import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient, type Client } from "@libsql/client";
import { assertDatabaseAllowed, guardProblems } from "../src/cms/env-guard";
import { LIVE_DATABASE_HOST } from "../src/lib/deploy-env";
import type { AppEnv } from "../src/lib/runtime-env";

const live = `libsql://${LIVE_DATABASE_HOST}`;

test("report and enforce agree on what is safe", () => {
  assert.deepEqual(
    guardProblems({
      appEnv: "prod",
      databaseUrl: live,
      paymentProvider: undefined,
      marker: null,
    }),
    [],
  );
  assert.deepEqual(
    guardProblems({
      appEnv: "prod",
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
      appEnv: "dev",
      databaseUrl: live,
      paymentProvider: "mock",
      marker: "development",
    }),
    ["Non-production must not use the live database hostname."],
  );
  assert.deepEqual(
    guardProblems({
      appEnv: "dev",
      databaseUrl: "libsql://sushinaa-cms-dev.aws-ap-south-1.turso.io",
      paymentProvider: "mock",
      marker: "development",
    }),
    [],
  );
  assert.deepEqual(
    guardProblems({
      appEnv: "local",
      databaseUrl: "file:/tmp/menu.db",
      paymentProvider: undefined,
      marker: null,
    }),
    ["Non-production must have the development marker."],
  );
});

const devRemote = "libsql://sushinaa-cms-dev.aws-ap-south-1.turso.io";
const otherRemote = "libsql://sushinaa-cms-other.aws-ap-south-1.turso.io";

type DbKind = "live" | "dev-remote" | "remote-unmarked" | "file";

function allows(env: AppEnv, kind: DbKind) {
  return (env === "prod" && kind === "live")
    || (env === "dev" && kind === "dev-remote")
    || (env === "local" && kind === "file");
}

async function markerClient(marked: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-guard-matrix-"));
  const url = `file:${dir}/menu.db`;
  const client = createClient({ url });
  if (marked) {
    await client.execute(
      "CREATE TABLE env_marker (id INTEGER PRIMARY KEY CHECK (id = 1), environment TEXT NOT NULL)",
    );
    await client.execute("INSERT INTO env_marker (id, environment) VALUES (1, 'development')");
  }
  return { dir, url, client };
}

test("APP_ENV and the database must match, and VERCEL_ENV does not decide", async () => {
  const marked = await markerClient(true);
  const unmarked = await markerClient(false);
  const keys = [
    "VERCEL",
    "VERCEL_ENV",
    "APP_ENV",
    "CMS_ENV_GUARD",
    "CMS_DATABASE_URL",
    "CMS_DATABASE_AUTH_TOKEN",
    "PAYMENT_PROVIDER",
  ] as const;
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const cases: { kind: DbKind; url: string; client: Client; marker: string | null }[] = [
    { kind: "live", url: live, client: unmarked.client, marker: null },
    { kind: "dev-remote", url: devRemote, client: marked.client, marker: "development" },
    { kind: "remote-unmarked", url: otherRemote, client: unmarked.client, marker: null },
    { kind: "file", url: marked.url, client: marked.client, marker: "development" },
  ];
  try {
    process.env.VERCEL = "1";
    process.env.CMS_ENV_GUARD = "enforce";
    process.env.PAYMENT_PROVIDER = "";
    process.env.CMS_DATABASE_AUTH_TOKEN = "";
    for (const vercelEnv of ["production", "preview"]) {
      process.env.VERCEL_ENV = vercelEnv;
      for (const app of ["prod", "dev", "local"] as const) {
        process.env.APP_ENV = app;
        for (const db of cases) {
          process.env.CMS_DATABASE_URL = db.url;
          const problems = guardProblems({
            appEnv: app,
            databaseUrl: db.url,
            paymentProvider: "",
            marker: db.marker,
          });
          const label = `${app} ${db.kind} ${vercelEnv}`;
          if (allows(app, db.kind)) {
            assert.deepEqual(problems, [], label);
            await assertDatabaseAllowed(db.client);
          } else {
            assert.notEqual(problems.length, 0, label);
            await assert.rejects(() => assertDatabaseAllowed(db.client), /cms-env-guard/, label);
          }
        }
      }
      for (const db of cases) {
        process.env.CMS_DATABASE_URL = db.url;
        delete process.env.APP_ENV;
        await assert.rejects(
          () => assertDatabaseAllowed(db.client),
          /APP_ENV is required on Vercel/,
        );
        process.env.APP_ENV = "https://not-a-secret.example/path";
        await assert.rejects(() => assertDatabaseAllowed(db.client), (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /APP_ENV must be prod, dev, or local/);
          assert.equal(error.message.includes("http"), false);
          assert.equal(error.message.includes(db.url), false);
          return true;
        });
      }
    }
    delete process.env.VERCEL;
    process.env.APP_ENV = "nope";
    await assert.rejects(
      () => assertDatabaseAllowed(marked.client),
      /APP_ENV must be prod, dev, or local/,
    );
  } finally {
    marked.client.close();
    unmarked.client.close();
    rmSync(marked.dir, { recursive: true, force: true });
    rmSync(unmarked.dir, { recursive: true, force: true });
    for (const key of keys) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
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

test("VERCEL_ENV=production with APP_ENV=dev keeps the dev database, noindex, and mock pay", () => {
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    const { createClient } = await import("@libsql/client");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "sushinaa-app-env-"));
    const client = createClient({ url: "file:" + dir + "/menu.db" });
    try {
      await client.execute("CREATE TABLE env_marker (id INTEGER PRIMARY KEY CHECK (id = 1), environment TEXT NOT NULL)");
      await client.execute("INSERT INTO env_marker (id, environment) VALUES (1, 'development')");
      const { isProductionDeployment } = await import("./src/lib/deploy-env.ts");
      const { assertDatabaseAllowed } = await import("./src/cms/env-guard.ts");
      assert.equal(isProductionDeployment(), false);
      await assertDatabaseAllowed(client);
      const robotsMod = await import("./src/app/robots.ts");
      const robots = robotsMod.default.default ?? robotsMod.default;
      assert.deepEqual(await robots(), { rules: { userAgent: "*", disallow: "/" } });
      const route = await import("./src/app/api/orders/[id]/mock-pay/route.ts");
      const response = await route.POST(
        new Request("http://localhost/api/orders/x/mock-pay", { method: "POST" }),
        { params: Promise.resolve({ id: "x" }) },
      );
      assert.equal(response.status, 403);
      assert.deepEqual(await response.json(), { code: "FORBIDDEN" });
    } finally {
      client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  `], {
    encoding: "utf8",
    cwd: process.cwd(),
    env: {
      ...process.env,
      VERCEL: "1",
      VERCEL_ENV: "production",
      APP_ENV: "dev",
      CMS_ENV_GUARD: "enforce",
      CMS_DATABASE_URL: "libsql://sushinaa-cms-dev.aws-ap-south-1.turso.io",
      CMS_DATABASE_AUTH_TOKEN: "",
      PAYMENT_PROVIDER: "mock",
    },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stderr, /cms-env-guard ok/);
});

test("initDb logs and continues in report mode, and refuses in enforce mode", () => {
  const report = boot("report");
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stderr, /cms-env-guard report: Non-production must have the development marker/);

  const enforce = boot("enforce");
  assert.notEqual(enforce.status, 0);
  assert.match(enforce.stderr, /cms-env-guard: Non-production must have the development marker/);
});
