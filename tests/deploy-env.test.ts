import { test } from "node:test";
import assert from "node:assert/strict";
import {
  databaseHost,
  isProductionDeployment,
  isValidFingerprint,
  sadadKeyFingerprint,
  showAmLabsCredit,
} from "../src/lib/deploy-env";

test("databaseHost strips trailing dots and ignores file urls", () => {
  assert.equal(
    databaseHost("libsql://example-db.turso.io."),
    "example-db.turso.io",
  );
  assert.equal(
    databaseHost("libsql://example-db.turso.io%2e"),
    "example-db.turso.io",
  );
  assert.equal(databaseHost("file:./data/menu.db"), null);
});

test("sadadKeyFingerprint trims and produces 64 lowercase hex chars", () => {
  const fp = sadadKeyFingerprint("  sample-key  ");
  assert.equal(fp, sadadKeyFingerprint("sample-key"));
  assert.equal(isValidFingerprint(fp), true);
  assert.equal(isValidFingerprint(fp.toUpperCase()), false);
  assert.equal(isValidFingerprint("short"), false);
});

test("isProductionDeployment follows APP_ENV, not VERCEL_ENV", () => {
  const prevAppEnv = process.env.APP_ENV;
  const prevVercelEnv = process.env.VERCEL_ENV;
  const prevVercel = process.env.VERCEL;
  try {
    process.env.VERCEL = "1";
    process.env.VERCEL_ENV = "production";
    process.env.APP_ENV = "dev";
    assert.equal(isProductionDeployment(), false);
    process.env.APP_ENV = "prod";
    assert.equal(isProductionDeployment(), true);
  } finally {
    if (prevAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = prevAppEnv;
    if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercelEnv;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});

test("showAmLabsCredit is always on", () => {
  assert.equal(showAmLabsCredit(), true);
});
