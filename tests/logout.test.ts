import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareTestDb } from "./helpers/test-db";

// `next/headers` throws outside a request scope, so `logout` cannot be called
// directly in a unit test. The tests run as CJS under tsx, so seed the require
// cache for it with a fake cookie jar before `auth.ts` is imported.
const deleted: string[] = [];
const jar = {
  get: () => ({ value: "probe-token" }),
  set: () => {},
  delete: (name: string) => {
    deleted.push(name);
  },
};
const headersPath = require.resolve("next/headers");
const cachedHeaders = require.cache[headersPath];
require.cache[headersPath] = {
  id: headersPath,
  filename: headersPath,
  loaded: true,
  exports: {
    cookies: async () => jar,
    headers: async () => new Headers(),
    draftMode: async () => ({}),
  },
} as never;
after(() => {
  if (cachedHeaders) require.cache[headersPath] = cachedHeaders;
  else delete require.cache[headersPath];
});

test("logout clears the cookie even when the session delete fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sn-logout-"));
  process.env.CMS_DATABASE_URL = `file:${dir}/menu.db`;
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "";
  await prepareTestDb(process.env.CMS_DATABASE_URL);

  const { logout } = await import("../src/cms/auth");
  const { db, initDb } = await import("../src/cms/db");
  await initDb();

  // Happy path: the session row is removed and the cookie is cleared.
  await logout(null);
  assert.deepEqual(deleted, ["sushinaa-admin"]);

  // Now make the connection read-only so the session delete throws. Sign-out
  // must still clear the cookie (and resolve) instead of leaving the browser
  // signed in; the failure is only logged server-side.
  deleted.length = 0;
  const errors: unknown[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  try {
    await db.execute("PRAGMA query_only=ON");
    await logout(null);
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(deleted, ["sushinaa-admin"]);
  assert.equal(errors.length, 1);
  assert.match(
    String(errors[0]),
    /Failed to end admin session in the database/,
  );
});
