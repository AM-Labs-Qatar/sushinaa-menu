
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import {
  assertDatabaseAllowed,
  STARTUP_DB_CHECK_ATTEMPTS,
  STARTUP_DB_CHECK_TIMEOUT_MS,
} from "../src/cms/env-guard";
import type { DbClient } from "../src/cms/sql";

const HOST = "sushinaa-cms-dev.aws-ap-south-1.turso.io";
const TOKEN = "fake-token-should-never-appear";
const URL_WITH_TOKEN = "libsql://" + HOST + "?authToken=" + TOKEN;

async function withEnv(run: () => Promise<void>) {
  const keys = ["APP_ENV", "CMS_ENV_GUARD", "CMS_DATABASE_URL", "CMS_DATABASE_AUTH_TOKEN", "VERCEL", "VERCEL_ENV"] as const;
  const previous = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.APP_ENV = "dev";
  process.env.CMS_ENV_GUARD = "enforce";
  process.env.CMS_DATABASE_URL = URL_WITH_TOKEN;
  process.env.CMS_DATABASE_AUTH_TOKEN = TOKEN;
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  try {
    await run();
  } finally {
    for (const k of keys) {
      const v = previous[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function fakeClient(execute: () => Promise<unknown>) {
  const calls = { count: 0 };
  const client = {
    execute: () => {
      calls.count += 1;
      return execute();
    },
  } as unknown as DbClient;
  return { client, calls };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

test("a hanging database fails the startup check after one retry, naming only the host", async () => {
  await withEnv(async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { client, calls } = fakeClient(() => new Promise(() => {}));
      let settled: unknown;
      const run = assertDatabaseAllowed(client).then(
        () => { settled = "resolved"; },
        (error) => { settled = error; },
      );
      await flush();
      assert.equal(calls.count, 1);
      mock.timers.tick(STARTUP_DB_CHECK_TIMEOUT_MS - 1);
      await flush();
      assert.equal(settled, undefined, "first attempt still waiting");
      mock.timers.tick(1);
      await flush();
      assert.equal(calls.count, 2, "one retry after the first timeout");
      assert.equal(settled, undefined, "retry still waiting");
      mock.timers.tick(STARTUP_DB_CHECK_TIMEOUT_MS);
      await flush();
      await run;
      const failure: unknown = settled;
      if (!(failure instanceof Error)) assert.fail("expected an Error, got " + String(failure));
      const message = (failure as Error).message;
      assert.match(message, /startup database check timed out for database host /);
      assert.ok(message.includes(HOST), message);
      assert.match(message, /after 2 attempts \(timed out, timed out\)/);
      assert.equal(message.includes("libsql://"), false);
      assert.equal(message.includes("authToken"), false);
      assert.equal(message.includes(TOKEN), false);
      assert.equal(message.includes(URL_WITH_TOKEN), false);
      assert.equal((failure as Error).cause, undefined);
    } finally {
      mock.timers.reset();
    }
  });
});

test("a retry that succeeds lets startup continue", async () => {
  await withEnv(async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      let n = 0;
      const { client, calls } = fakeClient(() => {
        n += 1;
        if (n === 1) return new Promise(() => {});
        return Promise.resolve({ rows: [{ environment: "development" }] });
      });
      const run = assertDatabaseAllowed(client);
      await flush();
      mock.timers.tick(STARTUP_DB_CHECK_TIMEOUT_MS);
      await flush();
      await run;
      assert.equal(calls.count, 2);
    } finally {
      mock.timers.reset();
    }
  });
});

test("a connection error is reported as failed, not timed out, and is retried once", async () => {
  await withEnv(async () => {
    const { client, calls } = fakeClient(() =>
      Promise.reject(new TypeError("fetch failed: " + URL_WITH_TOKEN)),
    );
    await assert.rejects(() => assertDatabaseAllowed(client), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /startup database check failed for database host /);
      assert.match(error.message, /after 2 attempts \(failed, failed\)/);
      assert.ok(error.message.includes(HOST));
      assert.equal(error.message.includes("libsql://"), false);
      assert.equal(error.message.includes(TOKEN), false);
      return true;
    });
    assert.equal(calls.count, STARTUP_DB_CHECK_ATTEMPTS);
  });
});

test("a missing env_marker table is still treated as no marker, without retry", async () => {
  await withEnv(async () => {
    process.env.CMS_ENV_GUARD = "report";
    const { client, calls } = fakeClient(() =>
      Promise.reject(new Error("SQLITE_UNKNOWN: no such table: env_marker")),
    );
    await assertDatabaseAllowed(client);
    assert.equal(calls.count, 1);
  });
});

test("a normal file database passes the startup check", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-startup-"));
  const client = createClient({ url: "file:" + dir + "/menu.db" });
  await client.execute(
    "CREATE TABLE env_marker (id INTEGER PRIMARY KEY CHECK (id = 1), environment TEXT NOT NULL)",
  );
  await client.execute("INSERT INTO env_marker (id, environment) VALUES (1, 'development')");
  const keys = ["APP_ENV", "CMS_ENV_GUARD", "CMS_DATABASE_URL"] as const;
  const previous = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    process.env.APP_ENV = "local";
    process.env.CMS_ENV_GUARD = "enforce";
    process.env.CMS_DATABASE_URL = "file:" + dir + "/menu.db";
    await assertDatabaseAllowed(client);
  } finally {
    client.close();
    rmSync(dir, { recursive: true, force: true });
    for (const k of keys) {
      const v = previous[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
