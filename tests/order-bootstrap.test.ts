import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { checkSrcNoDdl } from "../scripts/check-migrations";

function run(code: string, env: Record<string, string>) {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "--eval", code],
    {
      encoding: "utf8",
      timeout: 15000,
      env: {
        ...process.env,
        CMS_DATABASE_AUTH_TOKEN: "",
        CMS_PUBLIC_MENU_SOURCE_URL: "",
        ...env,
      },
    },
  );
  assert.equal(result.status, 0, result.stderr || String(result.error));
}

test("importing the order route with VERCEL=1 does not throw", () => {
  run(
    "import('./src/app/api/orders/route.ts').then(() => console.log('imported'))",
    {
      VERCEL: "1",
      VERCEL_ENV: "preview",
      APP_ENV: "dev",
      CMS_DATABASE_URL: "libsql://placeholder.invalid",
    },
  );
  run(
    "import('./src/app/api/orders/route.ts').then(() => console.log('imported'))",
    {
      VERCEL: "1",
      VERCEL_ENV: "preview",
      APP_ENV: "dev",
      CMS_DATABASE_URL: "",
    },
  );
});

test("src contains no runtime DDL statements", () => {
  assert.deepEqual(checkSrcNoDdl(join(process.cwd(), "src")), []);
});

test("mock gateway cannot be enabled in production", () => {
  run(
    `(async () => {
    const assert = (await import('node:assert/strict')).default;
    const guard = await import('./src/cms/env-guard.ts');
    assert.throws(() => guard.assertPaymentProviderAllowed(), /Production must not use a mock/);
    const route = (await import('./src/app/api/orders/[id]/mock-pay/route.ts')).default;
    const response = await route.POST(new Request('http://localhost/api/orders/x/mock-pay', {method:'POST'}), {params:Promise.resolve({id:'x'})});
    assert.equal(response.status,404);
  })().catch(e => { console.error(e); process.exit(1); })`,
    {
      VERCEL: "1",
      VERCEL_ENV: "production",
      APP_ENV: "prod",
      PAYMENT_PROVIDER: "mock",
      CMS_DATABASE_URL: "libsql://prod.example.turso.io",
    },
  );
});
