import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createClient } = require('@libsql/client');

// initDb is memoized per process, so each cold start runs in a subprocess,
// exactly as a fresh server instance would.
function runInitDb(url: string) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--eval',
    `import('./src/cms/db.ts').then(async m => { await m.initDb(); await m.db.execute('PRAGMA wal_checkpoint(TRUNCATE)'); })`,
  ], {
    encoding: 'utf8', timeout: 30000,
    env: { ...process.env, CMS_DATABASE_URL: url, CMS_DATABASE_AUTH_TOKEN: '', CMS_PUBLIC_MENU_SOURCE_URL: '', CMS_ENV_GUARD: 'report', VERCEL: '', VERCEL_ENV: 'preview' },
  });
  assert.equal(result.status, 0, result.stderr || String(result.error));
}

function changeCounter(path: string) {
  return readFileSync(path).readUInt32BE(24);
}

async function indexUnique(url: string) {
  const client = createClient({ url });
  try {
    const rows = (await client.execute(`PRAGMA index_list(orders)`)).rows;
    const row = rows.find((r: { name: unknown }) => String(r.name) === 'orders_branch_number');
    assert.ok(row, 'orders_branch_number must exist after initDb');
    return Number(row.unique);
  } finally {
    client.close();
  }
}

test('initDb rebuilds a UNIQUE orders_branch_number index as non-unique', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sushinaa-cold-'));
  const url = `file:${dir}/menu.db`;
  runInitDb(url);
  assert.equal(await indexUnique(url), 0);
  // Simulate the pre-fix state: migration 0003 created the index UNIQUE.
  const client = createClient({ url });
  try {
    await client.execute('DROP INDEX orders_branch_number');
    await client.execute('CREATE UNIQUE INDEX orders_branch_number ON orders(branch_id, order_number)');
  } finally {
    client.close();
  }
  assert.equal(await indexUnique(url), 1);
  runInitDb(url);
  assert.equal(await indexUnique(url), 0);
});

test('initDb on a correct database performs no write', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sushinaa-cold-'));
  const path = join(dir, 'menu.db');
  const url = `file:${path}`;
  runInitDb(url);
  assert.equal(await indexUnique(url), 0);
  const before = changeCounter(path);
  runInitDb(url);
  assert.equal(changeCounter(path), before);
  assert.equal(await indexUnique(url), 0);
});
