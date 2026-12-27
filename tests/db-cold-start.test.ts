import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { prepareTestDb } from "./helpers/test-db";

const require = createRequire(import.meta.url);
const { createClient } = require("@libsql/client");

// initDb is memoized per process, so each cold start runs in a subprocess,
// exactly as a fresh server instance would.
function runInitDb(url: string) {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--eval",
      `import('./src/cms/db.ts').then(async m => { await m.initDb(); await m.db.execute('PRAGMA wal_checkpoint(TRUNCATE)'); })`,
    ],
    {
      encoding: "utf8",
      timeout: 30000,
      env: {
        ...process.env,
        CMS_DATABASE_URL: url,
        CMS_DATABASE_AUTH_TOKEN: "",
        CMS_PUBLIC_MENU_SOURCE_URL: "",
        VERCEL: "",
        VERCEL_ENV: "preview",
      },
    },
  );
  assert.equal(result.status, 0, result.stderr || String(result.error));
}

function changeCounter(path: string) {
  return readFileSync(path).readUInt32BE(24);
}

async function indexUnique(url: string) {
  const client = createClient({ url });
  try {
    const rows = (await client.execute(`PRAGMA index_list(orders)`)).rows;
    const row = rows.find(
      (r: { name: unknown }) => String(r.name) === "orders_branch_number",
    );
    assert.ok(row, "orders_branch_number must exist after migrations");
    return Number(row.unique);
  } finally {
    client.close();
  }
}

test("migrations create a non-unique orders_branch_number index via 0025", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-cold-"));
  try {
    const url = `file:${dir}/menu.db`;
    await prepareTestDb(url);
    assert.equal(await indexUnique(url), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("initDb on a migrated database performs no write", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-cold-"));
  try {
    const path = join(dir, "menu.db");
    const url = `file:${path}`;
    await prepareTestDb(url);
    runInitDb(url);
    assert.equal(await indexUnique(url), 0);
    const before = changeCounter(path);
    runInitDb(url);
    assert.equal(changeCounter(path), before);
    assert.equal(await indexUnique(url), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
