import { test } from "node:test";
import assert from "node:assert/strict";
import { appEnv, appEnvOrNull } from "../src/lib/runtime-env";
import { isProductionDeployment } from "../src/lib/deploy-env";
import { resolvePaymentProvider } from "../src/ordering/payment-gateway/resolve";

const keys = [
  "VERCEL",
  "VERCEL_ENV",
  "APP_ENV",
  "PAYMENT_PROVIDER",
  "SADAD_SECRET_KEY",
  "SADAD_MERCHANT_ID",
  "SADAD_PUBLIC_ORIGIN",
] as const;

function restore(previous: Record<string, string | undefined>) {
  for (const key of keys) {
    const value = previous[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function snapshot() {
  return Object.fromEntries(keys.map((key) => [key, process.env[key]]));
}

test("appEnv is strict on Vercel and local off Vercel", () => {
  const previous = snapshot();
  try {
    delete process.env.VERCEL;
    delete process.env.APP_ENV;
    assert.equal(appEnv(), "local");
    assert.equal(appEnvOrNull(), "local");
    process.env.APP_ENV = "  ";
    assert.equal(appEnv(), "local");
    process.env.APP_ENV = " dev ";
    assert.equal(appEnv(), "dev");
    process.env.APP_ENV = "PROD";
    assert.throws(
      () => appEnv(),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /APP_ENV must be prod, dev, or local/);
        assert.equal(error.message.includes("PROD"), false);
        return true;
      },
    );
    assert.equal(appEnvOrNull(), null);

    process.env.VERCEL = "1";
    delete process.env.APP_ENV;
    assert.throws(() => appEnv(), /APP_ENV is required on Vercel/);
    assert.equal(appEnvOrNull(), null);
    process.env.APP_ENV = "prod";
    assert.equal(appEnv(), "prod");
    assert.equal(isProductionDeployment(), true);
    process.env.APP_ENV = "local";
    process.env.VERCEL_ENV = "production";
    assert.equal(appEnv(), "local");
    assert.equal(isProductionDeployment(), false);
    assert.equal(appEnvOrNull(), "local");
  } finally {
    restore(previous);
  }
});

test("an empty payment provider follows APP_ENV, not VERCEL_ENV", () => {
  const previous = snapshot();
  try {
    process.env.VERCEL = "1";
    process.env.VERCEL_ENV = "production";
    process.env.PAYMENT_PROVIDER = "";
    process.env.SADAD_SECRET_KEY = "";
    process.env.SADAD_MERCHANT_ID = "";
    process.env.SADAD_PUBLIC_ORIGIN = "";
    process.env.APP_ENV = "prod";
    assert.equal(resolvePaymentProvider(), "pay_at_pickup");
    process.env.APP_ENV = "dev";
    assert.equal(resolvePaymentProvider(), "mock");
  } finally {
    restore(previous);
  }
});
