import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import {
  CATALOG_TABLES,
  copyMenuAndMedia,
  CopyRefused,
  NEVER_PROMOTE_TABLES,
  readOnlySource,
} from "../scripts/copy-to-dev";
import { copyDevMenuToLive } from "../scripts/copy-dev-menu-to-live";
import { migrate, MigrateRefused } from "../scripts/migrate";
import { baseline, BaselineRefused } from "../scripts/baseline";
import {
  checkMigrationDir,
  checkSrcNoDdl,
  migrationViolations,
} from "../scripts/check-migrations";
import { secretHits } from "../scripts/secret-scan";

const SCHEMA = [
  `CREATE TABLE menu (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, content TEXT NOT NULL)`,
  `CREATE TABLE media (id TEXT PRIMARY KEY, content BLOB NOT NULL, type TEXT NOT NULL)`,
  `CREATE TABLE sessions (token TEXT PRIMARY KEY, expires INTEGER NOT NULL)`,
  `CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT, action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT, label TEXT, diff TEXT, ip TEXT, user_agent TEXT)`,
  `CREATE TABLE login_attempts (key TEXT PRIMARY KEY, failures INTEGER NOT NULL, started INTEGER NOT NULL)`,
];

async function sourceDb(
  dir: string,
  revision: number,
  marker: "production" | "development" = "production",
) {
  const url = `file:${dir}/source-${marker}.db`;
  const db = createClient({ url });
  await db.batch(
    [
      ...SCHEMA,
      `CREATE TABLE env_marker (id INTEGER PRIMARY KEY CHECK (id = 1), environment TEXT NOT NULL)`,
    ],
    "write",
  );
  await db.execute({
    sql: "INSERT INTO env_marker (id, environment) VALUES (1, ?)",
    args: [marker],
  });
  await db.execute({
    sql: "INSERT INTO menu (id, revision, content) VALUES (1, ?, ?)",
    args: [
      revision,
      JSON.stringify({ dishes: [{ id: "burger" }, { id: "gyoza" }] }),
    ],
  });
  await db.execute({
    sql: "INSERT INTO media (id, content, type) VALUES (?, ?, ?)",
    args: ["abc", Buffer.from("photo"), "image/webp"],
  });
  await db.execute({
    sql: "INSERT INTO sessions (token, expires) VALUES (?, ?)",
    args: ["secret-session", 1],
  });
  await db.execute({
    sql: "INSERT INTO audit (at, action, entity_type) VALUES ('t', 'edit', 'dish')",
    args: [],
  });
  await db.execute({
    sql: "INSERT INTO login_attempts (key, failures, started) VALUES ('ip', 1, 1)",
    args: [],
  });
  db.close();
  return url;
}

test("the copy refreshes dev from production marker, writes the marker once, and never reads private tables", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-copy-"));
  try {
    const sourceUrl = await sourceDb(dir, 4, "production");
    const targetUrl = `file:${dir}/target.db`;
    const first = await copyMenuAndMedia({
      sourceUrl,
      targetUrl,
      allowFileFixture: true,
    });
    assert.deepEqual(first, { revision: 4, dishes: 2, media: 1 });

    const target = createClient({ url: targetUrl });
    const marker = await target.execute(
      "SELECT environment FROM env_marker WHERE id = 1",
    );
    assert.equal(marker.rows[0].environment, "development");
    const media = await target.execute("SELECT id, type FROM media");
    assert.equal(String(media.rows[0].id), "abc");
    await assert.rejects(
      target.execute("SELECT * FROM sessions"),
      /no such table/i,
    );
    await assert.rejects(
      target.execute("SELECT * FROM audit"),
      /no such table/i,
    );
    await assert.rejects(
      target.execute("SELECT * FROM login_attempts"),
      /no such table/i,
    );
    target.close();

    const source = createClient({ url: sourceUrl });
    await source.execute({
      sql: "UPDATE menu SET revision = 5, content = ? WHERE id = 1",
      args: [JSON.stringify({ dishes: [{ id: "burger" }] })],
    });
    const stillThere = await source.execute(
      "SELECT COUNT(*) AS n FROM sessions",
    );
    assert.equal(Number(stillThere.rows[0].n), 1);
    source.close();

    const second = await copyMenuAndMedia({
      sourceUrl,
      targetUrl,
      allowFileFixture: true,
    });
    assert.equal(second.revision, 5);
    assert.equal(second.dishes, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("copy refuses a non-production source and a target marked production", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-copy-refuse-"));
  try {
    const devSource = await sourceDb(dir, 1, "development");
    const targetUrl = `file:${dir}/target.db`;
    await assert.rejects(
      copyMenuAndMedia({
        sourceUrl: devSource,
        targetUrl,
        allowFileFixture: true,
      }),
      /source marker is not production/i,
    );

    const prodSource = await sourceDb(dir, 1, "production");
    const target = createClient({ url: targetUrl });
    await target.execute(
      "CREATE TABLE env_marker (id INTEGER PRIMARY KEY CHECK (id = 1), environment TEXT NOT NULL)",
    );
    await target.execute(
      "INSERT INTO env_marker (id, environment) VALUES (1, 'production')",
    );
    await target.execute(
      "CREATE TABLE menu (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, content TEXT NOT NULL)",
    );
    await target.execute({
      sql: "INSERT INTO menu (id, revision, content) VALUES (1, 9, ?)",
      args: ["keep"],
    });
    target.close();

    await assert.rejects(
      copyMenuAndMedia({
        sourceUrl: prodSource,
        targetUrl,
        allowFileFixture: true,
      }),
      /not development/,
    );
    const after = createClient({ url: targetUrl });
    const menu = await after.execute("SELECT content FROM menu WHERE id = 1");
    assert.equal(String(menu.rows[0].content), "keep");
    after.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the source client rejects anything except menu, media, and env_marker", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-ro-"));
  try {
    const url = await sourceDb(dir, 1, "production");
    const source = readOnlySource(createClient({ url }));
    await assert.rejects(source.execute("SELECT * FROM sessions"), CopyRefused);
    await assert.rejects(
      source.batch(["DELETE FROM menu"], "write"),
      CopyRefused,
    );
    source.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrations apply once on a file database, enforce marker against APP_ENV, and second run is a no-op", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-migrate-"));
  try {
    const url = `file:${dir}/menu.db`;
    assert.equal(await migrate(url, undefined, { appEnv: "local" }), 37);
    assert.equal(await migrate(url, undefined, { appEnv: "local" }), 0);

    const db = createClient({ url });
    const tables = await db.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    const names = tables.rows.map((row) => String(row.name));
    for (const table of [
      "menu",
      "orders",
      "order_tenders",
      "payment_events",
      "coupons",
      "staff_users",
      "staff_sessions",
      "staff_user_branches",
      "supervisor_pins",
      "supervisor_approvals",
      "cashier_shifts",
      "business_day_closes",
      "shift_cash_movements",
      "pos_shift_settings",
      "env_marker",
      "schema_migrations",
      "order_activity",
    ]) {
      assert.ok(names.includes(table), `missing table ${table}`);
    }
    const applied = await db.execute(
      "SELECT id FROM schema_migrations ORDER BY id",
    );
    assert.equal(applied.rows.length, 37);
    assert.equal(String(applied.rows[36]!.id), "0037");
    const triggers = await db.execute(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'orders' ORDER BY name",
    );
    assert.deepEqual(
      triggers.rows.map((row) => String(row.name)),
      [
        "order_activity_delete",
        "order_activity_insert",
        "order_activity_update",
      ],
    );
    const orderCols = (await db.execute("PRAGMA table_info(orders)")).rows.map(
      (row) => String(row.name),
    );
    assert.ok(!orderCols.includes("last_reconciled_at"));
    const indexes = await db.execute(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('orders_kitchen_live', 'orders_kitchen_status', 'orders_kitchen_sort', 'orders_kitchen_sort_all', 'orders_kitchen_arrived', 'order_edits_order_kind') ORDER BY name",
    );
    assert.deepEqual(
      indexes.rows.map((row) => String(row.name)),
      [
        "order_edits_order_kind",
        "orders_kitchen_arrived",
        "orders_kitchen_live",
        "orders_kitchen_sort",
        "orders_kitchen_sort_all",
        "orders_kitchen_status",
      ],
    );

    // APP_ENV=prod refuses missing or development marker
    await assert.rejects(
      migrate(url, undefined, { appEnv: "prod" }),
      MigrateRefused,
    );
    await db.execute(
      "INSERT INTO env_marker (id, environment) VALUES (1, 'development')",
    );
    await assert.rejects(
      migrate(url, undefined, { appEnv: "prod" }),
      MigrateRefused,
    );
    assert.equal(await migrate(url, undefined, { appEnv: "dev" }), 0);

    // Production marker refuses dev & local
    await db.execute(
      "UPDATE env_marker SET environment = 'production' WHERE id = 1",
    );
    await assert.rejects(
      migrate(url, undefined, { appEnv: "dev" }),
      MigrateRefused,
    );
    await assert.rejects(
      migrate(url, undefined, { appEnv: "local" }),
      MigrateRefused,
    );
    assert.equal(await migrate(url, undefined, { appEnv: "prod" }), 0);

    // Checksum change refuses
    await db.execute(
      "UPDATE schema_migrations SET checksum = 'bad' WHERE id = '0001'",
    );
    await assert.rejects(
      migrate(url, undefined, { appEnv: "prod" }),
      /changed after it was applied/,
    );
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("baseline verifies 0001-0023 via PRAGMA, records them, and migrate runs 0024-0037", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-baseline-"));
  try {
    const url = `file:${dir}/legacy-prod.db`;
    const db = createClient({ url });
    const migDir = join(process.cwd(), "db/migrations");
    const legacyFiles = readdirSync(migDir)
      .filter((name) => name.endsWith(".sql") && Number(name.slice(0, 4)) <= 23)
      .sort();
    for (const file of legacyFiles) {
      await db.executeMultiple(readFileSync(join(migDir, file), "utf8"));
    }
    // Simulate prod created via runtime DDL without schema_migrations rows
    await db.execute("DROP TABLE schema_migrations");
    db.close();

    assert.equal(await baseline(url, undefined, { appEnv: "prod" }), 23);
    assert.equal(await baseline(url, undefined, { appEnv: "prod" }), 0);

    const checkBefore = createClient({ url });
    const idxBefore = (
      await checkBefore.execute("PRAGMA index_list(orders)")
    ).rows.find((r) => String(r.name) === "orders_branch_number");
    assert.equal(Number(idxBefore?.unique), 1);
    const tablesBefore = (
      await checkBefore.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='env_marker'",
      )
    ).rows;
    assert.equal(tablesBefore.length, 0);
    await checkBefore.execute(
      "CREATE TABLE env_marker (id INTEGER PRIMARY KEY CHECK (id = 1), environment TEXT NOT NULL)",
    );
    await checkBefore.execute(
      "INSERT INTO env_marker (id, environment) VALUES (1, 'production')",
    );
    checkBefore.close();

    // Now migrate runs 0024 through 0037
    assert.equal(await migrate(url, undefined, { appEnv: "prod" }), 14);
    assert.equal(await migrate(url, undefined, { appEnv: "prod" }), 0);

    const checkAfter = createClient({ url });
    const idxAfter = (
      await checkAfter.execute("PRAGMA index_list(orders)")
    ).rows.find((r) => String(r.name) === "orders_branch_number");
    assert.equal(Number(idxAfter?.unique), 0);
    const markerCols = (
      await checkAfter.execute("PRAGMA table_info(env_marker)")
    ).rows.map((r) => String(r.name));
    assert.ok(markerCols.includes("sadad_mode"));
    assert.ok(markerCols.includes("sadad_key_fp"));
    assert.ok(markerCols.includes("sadad_peer_fp"));
    const ordersAfter = (
      await checkAfter.execute("PRAGMA table_info(orders)")
    ).rows.map((r) => String(r.name));
    assert.ok(!ordersAfter.includes("last_reconciled_at"));
    checkAfter.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("baseline refuses a missing column or a changed checksum without writing schema_migrations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-baseline-refuse-"));
  try {
    // 1. Missing column (stop at 0021, missing 0022 payment_attention)
    const missingUrl = `file:${dir}/missing-col.db`;
    const missingDb = createClient({ url: missingUrl });
    const migDir = join(process.cwd(), "db/migrations");
    const files21 = readdirSync(migDir)
      .filter((name) => name.endsWith(".sql") && Number(name.slice(0, 4)) <= 21)
      .sort();
    for (const file of files21) {
      await missingDb.executeMultiple(readFileSync(join(migDir, file), "utf8"));
    }
    await missingDb.execute("DROP TABLE schema_migrations");
    missingDb.close();

    await assert.rejects(
      baseline(missingUrl, undefined, { appEnv: "local" }),
      BaselineRefused,
    );
    const verifyMissing = createClient({ url: missingUrl });
    const hasTable = (
      await verifyMissing.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'",
      )
    ).rows;
    assert.equal(hasTable.length, 0);
    verifyMissing.close();

    // 2. Changed checksum
    const badSumUrl = `file:${dir}/bad-sum.db`;
    const badDb = createClient({ url: badSumUrl });
    const files23 = readdirSync(migDir)
      .filter((name) => name.endsWith(".sql") && Number(name.slice(0, 4)) <= 23)
      .sort();
    for (const file of files23) {
      await badDb.executeMultiple(readFileSync(join(migDir, file), "utf8"));
    }
    await badDb.execute(
      "INSERT INTO schema_migrations (id, name, checksum, applied_at) VALUES ('0001', '0001_baseline.sql', 'wrong-checksum', '2026-01-01T00:00:00.000Z')",
    );
    badDb.close();
    await assert.rejects(
      baseline(badSumUrl, undefined, { appEnv: "local" }),
      /checksum mismatch/i,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check-migrations enforces DROP/RENAME rules and forbids CREATE/ALTER/DROP in src/", () => {
  assert.deepEqual(checkMigrationDir(join(process.cwd(), "db/migrations")), []);
  assert.deepEqual(checkSrcNoDdl(join(process.cwd(), "src")), []);
  assert.equal(
    migrationViolations("ALTER TABLE menu RENAME TO old;").length,
    1,
  );
  assert.equal(migrationViolations("DROP TABLE menu;").length, 1);
  assert.equal(
    migrationViolations("DROP TABLE IF EXISTS menu; -- allow-drop-index")
      .length,
    1,
  );
  assert.equal(migrationViolations("DROP INDEX IF EXISTS idx_x;").length, 1);
  assert.equal(
    migrationViolations(
      "DROP INDEX IF EXISTS orders_branch_number; -- allow-drop-index rebuild",
    ).length,
    0,
  );
  assert.equal(
    migrationViolations("ALTER TABLE orders DROP COLUMN note;").length,
    1,
  );
  assert.equal(
    migrationViolations(
      "ALTER TABLE orders DROP COLUMN note; -- allow-drop-column unused",
    ).length,
    0,
  );
  assert.equal(
    migrationViolations(
      "DROP INDEX IF EXISTS orders_branch_number; -- allow-drop-index",
    ).length,
    1,
  );
  assert.equal(
    migrationViolations(
      "ALTER TABLE orders DROP COLUMN note; -- allow-drop-column  ",
    ).length,
    1,
  );

  const dir = mkdtempSync(join(tmpdir(), "sushinaa-src-ddl-"));
  try {
    mkdirSync(join(dir, "cms"), { recursive: true });
    writeFileSync(
      join(dir, "cms/bad.ts"),
      'await db.execute("CREATE TABLE foo (id TEXT)");\n',
    );
    writeFileSync(
      join(dir, "cms/bad2.ts"),
      'await db.execute("ALTER TABLE foo ADD COLUMN x TEXT");\n',
    );
    writeFileSync(
      join(dir, "cms/bad3.ts"),
      'await db.execute("DROP INDEX IF EXISTS bar");\n',
    );
    const hits = checkSrcNoDdl(dir);
    assert.equal(hits.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  assert.deepEqual(secretHits("notes.md", "token eyJabc.def.ghi"), []);
  const fakeTokenLiteral = `${["CMS_DATABASE", "AUTH_TOKEN"].join("_")}="abcdefghijklm"`;
  assert.equal(secretHits("notes.md", fakeTokenLiteral).length, 1);
  assert.deepEqual(secretHits(".env.example", fakeTokenLiteral), []);
  assert.deepEqual(
    secretHits("src/app/page.tsx", "process.env.NEXT_PUBLIC_SENTRY_DSN"),
    [],
  );
  assert.equal(
    secretHits(
      "src/app/page.tsx",
      `process.env.${["NEXT_PUBLIC", "CMS_DATABASE_AUTH_TOKEN"].join("_")}`,
    ).length,
    1,
  );
  assert.equal(
    secretHits(
      "src/app/page.tsx",
      `process.env.${["NEXT_PUBLIC", "SENTRY_AUTH_TOKEN"].join("_")}`,
    ).length,
    1,
  );
  const pw = ["pass", "word"].join("");
  assert.equal(
    secretHits("tests/a.test.ts", `{ ${pw}: 'hunter22' }`).length,
    1,
  );
  assert.equal(
    secretHits("tests/a.spec.ts", `const ${pw}='letmein1';`).length,
    1,
  );
  assert.equal(
    secretHits("tests/a.test.ts", `const ENV_${pw.toUpperCase()} = "letmein1";`)
      .length,
    1,
  );
  assert.equal(
    secretHits("tests/a.test.ts", `hash${"P"}assword('letmein1')`).length,
    1,
  );
  assert.equal(
    secretHits("tests/a.test.ts", `staff${"P"}asswordMatches(user, 'letmein1')`)
      .length,
    1,
  );
  assert.deepEqual(
    secretHits("tests/a.test.ts", `{ ${pw}: testPassword() }`),
    [],
  );
  assert.deepEqual(
    secretHits(
      "src/a.tsx",
      `<input name="${pw}" type="${pw}" autoComplete="new-${pw}" />`,
    ),
    [],
  );
});

test("catalog allowlist is menu+media; coupons and orders are never promote targets", () => {
  assert.deepEqual([...CATALOG_TABLES], ["menu", "media"]);
  assert.ok(NEVER_PROMOTE_TABLES.includes("coupons"));
  assert.ok(NEVER_PROMOTE_TABLES.includes("orders"));
  const sources = [
    readFileSync(join(process.cwd(), "scripts/copy-to-dev.ts"), "utf8"),
    readFileSync(
      join(process.cwd(), "scripts/copy-dev-menu-to-live.ts"),
      "utf8",
    ),
  ].join("\n");
  for (const table of NEVER_PROMOTE_TABLES) {
    assert.equal(
      new RegExp(
        `\\b(?:FROM|INTO|UPDATE|DELETE FROM)\\s+${table}\\b`,
        "i",
      ).test(sources),
      false,
      `copy scripts must not SQL-touch ${table}`,
    );
  }
});

test("dev→live promote checks markers, copies menu/media with confirm, and refuses without it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-promote-"));
  try {
    const sourceUrl = await sourceDb(dir, 8, "development");
    const source = createClient({ url: sourceUrl });
    await source.execute(
      `CREATE TABLE coupons (id TEXT PRIMARY KEY, code TEXT NOT NULL)`,
    );
    await source.execute({
      sql: "INSERT INTO coupons (id, code) VALUES (?, ?)",
      args: ["c1", "DEVONLY"],
    });
    source.close();

    const targetUrl = `file:${dir}/live.db`;
    const live = createClient({ url: targetUrl });
    await live.batch(
      [
        ...SCHEMA,
        `CREATE TABLE env_marker (id INTEGER PRIMARY KEY CHECK (id = 1), environment TEXT NOT NULL)`,
      ],
      "write",
    );
    await live.execute(
      "INSERT INTO env_marker (id, environment) VALUES (1, 'production')",
    );
    await live.execute({
      sql: "INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)",
      args: [JSON.stringify({ dishes: [{ id: "old" }] })],
    });
    await live.execute({
      sql: "INSERT INTO sessions (token, expires) VALUES (?, ?)",
      args: ["keep-me", 9],
    });
    live.close();

    await assert.rejects(
      copyDevMenuToLive({ sourceUrl, targetUrl, allowFileFixture: true }),
      /CONFIRM_LIVE_MENU_COPY/,
    );

    const result = await copyDevMenuToLive({
      sourceUrl,
      targetUrl,
      allowFileFixture: true,
      confirm: "sushinaa-cms",
    });
    assert.deepEqual(result, { revision: 8, dishes: 2, media: 1 });

    const after = createClient({ url: targetUrl });
    const menu = await after.execute(
      "SELECT revision, content FROM menu WHERE id = 1",
    );
    assert.equal(Number(menu.rows[0].revision), 8);
    const sessions = await after.execute("SELECT token FROM sessions");
    assert.equal(String(sessions.rows[0].token), "keep-me");
    await assert.rejects(
      after.execute("SELECT * FROM coupons"),
      /no such table/i,
    );
    after.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dev→live promote refuses file targets outside fixtures and identical endpoints", async () => {
  await assert.rejects(
    copyDevMenuToLive({
      sourceUrl: "file:/tmp/dev.db",
      targetUrl: "file:/tmp/live.db",
      confirm: "sushinaa-cms",
    }),
    /Remote URLs are required/i,
  );
  await assert.rejects(
    copyDevMenuToLive({
      sourceUrl: "libsql://same-db.turso.io",
      targetUrl: "libsql://same-db.turso.io",
      confirm: "sushinaa-cms",
    }),
    /different databases/i,
  );
});
