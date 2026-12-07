import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import {
  assertRuntimeIdentity,
  evaluateRuntimeIdentity,
  resetRuntimeIdentityCacheForTests,
} from "../src/cms/env-guard";
import { sadadKeyFingerprint } from "../src/lib/deploy-env";
import { markEnv, MarkEnvRefused } from "../scripts/mark-env";
import { markTestDb, migrateTestDb, prepareTestDb } from "./helpers/test-db";

const LIVE_KEY = "sadad-live-secret-fixture-alpha";
const TEST_KEY = "sadad-test-secret-fixture-beta";
const OTHER_KEY = "sadad-other-secret-fixture-gamma";
const LIVE_FP = sadadKeyFingerprint(LIVE_KEY);
const TEST_FP = sadadKeyFingerprint(TEST_KEY);

type MatrixAppEnv = "prod" | "dev" | "local" | "unset-on-Vercel";
type MatrixMarker = "production" | "development" | "missing";
type MatrixSadadMode = "live" | "test" | "missing";
type MatrixFp = "matches_key_fp" | "matches_peer_fp" | "matches_neither" | "key_fp_equals_peer_fp" | "peer_missing";
type MatrixProvider = "sadad" | "mock" | "pay_at_pickup";

function isComboAllowed(
  envKind: MatrixAppEnv,
  markerKind: MatrixMarker,
  sadadMode: MatrixSadadMode,
  fpKind: MatrixFp,
  provider: MatrixProvider,
) {
  if (envKind === "unset-on-Vercel") return false;
  if (fpKind === "key_fp_equals_peer_fp" || fpKind === "peer_missing") return false;
  if (fpKind !== "matches_key_fp") return false;

  if (envKind === "prod") {
    return (
      markerKind === "production" &&
      sadadMode === "live" &&
      (provider === "sadad" || provider === "pay_at_pickup")
    );
  }
  if (envKind === "dev") {
    return markerKind === "development" && sadadMode === "test";
  }
  // local
  if (markerKind !== "development") return false;
  if (provider === "sadad") return sadadMode === "test";
  return sadadMode === "test" || sadadMode === "missing";
}

test("full identity matrix enforces APP_ENV x marker x SADAD_MODE x fingerprint x provider against file: DBs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sn-identity-matrix-"));
  const dbPath = join(dir, "matrix.db");
  const dbUrl = `file:${dbPath}`;
  await migrateTestDb(dbUrl);
  const client = createClient({ url: dbUrl });

  const envKinds: MatrixAppEnv[] = ["prod", "dev", "local", "unset-on-Vercel"];
  const markerKinds: MatrixMarker[] = ["production", "development", "missing"];
  const sadadModes: MatrixSadadMode[] = ["live", "test", "missing"];
  const fpKinds: MatrixFp[] = [
    "matches_key_fp",
    "matches_peer_fp",
    "matches_neither",
    "key_fp_equals_peer_fp",
    "peer_missing",
  ];
  const providers: MatrixProvider[] = ["sadad", "mock", "pay_at_pickup"];

  let checked = 0;
  let passed = 0;
  try {
    for (const markerKind of markerKinds) {
      for (const fpKind of fpKinds) {
        if (markerKind === "missing") {
          await client.execute("DELETE FROM env_marker");
        } else {
          const isProdMarker = markerKind === "production";
          const expectedKeyFp = isProdMarker ? LIVE_FP : TEST_FP;
          const peerFp =
            fpKind === "key_fp_equals_peer_fp"
              ? expectedKeyFp
              : fpKind === "peer_missing"
                ? null
                : isProdMarker
                  ? TEST_FP
                  : LIVE_FP;
          await markTestDb(dbUrl, {
            environment: markerKind,
            sadadMode: isProdMarker ? "live" : "test",
            sadadKeyFp: expectedKeyFp,
            sadadPeerFp: peerFp,
          });
        }

        for (const envKind of envKinds) {
          for (const sadadMode of sadadModes) {
            for (const provider of providers) {
              checked += 1;
              const isProdMarker = markerKind === "production";
              const keyForEnv =
                fpKind === "matches_key_fp" || fpKind === "key_fp_equals_peer_fp" || fpKind === "peer_missing"
                  ? isProdMarker || envKind === "prod"
                    ? envKind === "prod"
                      ? LIVE_KEY
                      : isProdMarker
                        ? LIVE_KEY
                        : TEST_KEY
                    : TEST_KEY
                  : fpKind === "matches_peer_fp"
                    ? isProdMarker
                      ? TEST_KEY
                      : LIVE_KEY
                    : OTHER_KEY;

              const origin =
                envKind === "prod"
                  ? "https://order.sushinaa.qa"
                  : envKind === "dev"
                    ? "https://test-dev.vercel.app"
                    : "http://localhost:3005";

              const env: Record<string, string | undefined> = {
                VERCEL: envKind === "unset-on-Vercel" ? "1" : "",
                APP_ENV: envKind === "unset-on-Vercel" ? "" : envKind,
                PAYMENT_PROVIDER: provider,
                SADAD_MODE: sadadMode === "missing" ? "" : sadadMode,
                SADAD_SECRET_KEY: keyForEnv,
                SADAD_MERCHANT_ID: "7015085",
                SADAD_PUBLIC_ORIGIN: origin,
              };

              const shouldPass = isComboAllowed(envKind, markerKind, sadadMode, fpKind, provider);
              if (shouldPass) {
                passed += 1;
                const identity = await assertRuntimeIdentity(client, {
                  bypassCache: true,
                  env,
                  databaseUrl: dbUrl,
                });
                assert.equal(identity.paymentProvider, provider);
              } else {
                await assert.rejects(
                  assertRuntimeIdentity(client, {
                    bypassCache: true,
                    env,
                    databaseUrl: dbUrl,
                  }),
                  (error: unknown) => {
                    assert.ok(error instanceof Error);
                    assert.equal(error.message.includes(LIVE_KEY), false);
                    assert.equal(error.message.includes(TEST_KEY), false);
                    assert.equal(error.message.includes(OTHER_KEY), false);
                    assert.equal(error.message.includes(LIVE_FP), false);
                    assert.equal(error.message.includes(TEST_FP), false);
                    return true;
                  },
                  `Expected failure for ${envKind}/${markerKind}/${sadadMode}/${fpKind}/${provider}`,
                );
              }
            }
          }
        }
      }
    }
    assert.equal(checked, 4 * 3 * 3 * 5 * 3);
    assert.ok(passed > 0);
  } finally {
    client.close();
    resetRuntimeIdentityCacheForTests();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("evaluateRuntimeIdentity fails closed with SADAD_KEY_FINGERPRINT_MISMATCH without leaking key or full hash", () => {
  assert.throws(
    () =>
      evaluateRuntimeIdentity({
        databaseUrl: "file:/tmp/dev.db",
        env: {
          APP_ENV: "dev",
          PAYMENT_PROVIDER: "sadad",
          SADAD_MODE: "test",
          SADAD_SECRET_KEY: LIVE_KEY,
          SADAD_MERCHANT_ID: "7015085",
          SADAD_PUBLIC_ORIGIN: "https://test-dev.vercel.app",
        },
        marker: {
          environment: "development",
          sadadMode: "test",
          sadadKeyFp: TEST_FP,
          sadadPeerFp: LIVE_FP,
        },
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "SADAD_KEY_FINGERPRINT_MISMATCH");
      assert.equal(error.message.includes(LIVE_KEY), false);
      assert.equal(error.message.includes(LIVE_FP), false);
      assert.equal(error.message.includes(TEST_FP), false);
      return true;
    },
  );
});

test("equal, missing, or mismatched fingerprints throw BEFORE any DB write or Sadad call across entrypoints", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sn-fail-before-write-"));
  const dbUrl = `file:${dir}/orders.db`;
  await prepareTestDb(dbUrl, {
    environment: "development",
    sadadMode: "test",
    sadadKeyFp: TEST_FP,
    sadadPeerFp: null,
  });

  // Insert one placed order directly via SQL so beginHostedCheckout / applyVerifiedFact / reconcile can target it.
  const client = createClient({ url: dbUrl });
  const orderId = "SU-00000000-0000-4000-8000-000000000001";
  const oldCreated = new Date(Date.now() - 60 * 60_000).toISOString();
  await client.execute({
    sql: `INSERT INTO orders (id,branch_id,status,payment_method,session_hash,idempotency_key,request_hash,snapshot,total_minor,currency,customer_phone,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    args: [
      orderId,
      "down-town",
      "placed",
      "sadad",
      "sess",
      "idem-1",
      "req-1",
      JSON.stringify({ branchId: "down-town" }),
      500,
      "QAR",
      "97455551234",
      oldCreated,
      oldCreated,
    ],
  });
  client.close();

  const runProbe = (scenario: string, secretKey: string, expectBootPass = false) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
        import assert from 'node:assert/strict';
        globalThis.fetch = () => { throw new Error('SADAD_OR_NETWORK_MUST_NOT_BE_CALLED'); };
        const scenario = ${JSON.stringify(scenario)};
        const expectBootPass = ${JSON.stringify(expectBootPass)};
        if (scenario === 'initDb') {
          const { initDb } = await import('./src/cms/db.ts');
          const { assertRuntimeIdentity } = await import('./src/cms/env-guard.ts');
          if (expectBootPass) {
            await initDb();
            // Boot cache must never satisfy a full payment identity check when peer_fp is missing.
            await assert.rejects(assertRuntimeIdentity(), (e) => e instanceof Error && 'code' in e && String(e.code) === 'SADAD_KEY_FINGERPRINT_MISSING');
          } else {
            await assert.rejects(initDb(), (e) => e instanceof Error && 'code' in e && /^SADAD_KEY_FINGERPRINT_/.test(String(e.code)));
          }
        } else if (scenario === 'begin') {
          const { beginHostedCheckout } = await import('./src/ordering/checkout/begin-payment.ts');
          await assert.rejects(beginHostedCheckout(${JSON.stringify(orderId)}, 'raw-session'), (e) => e instanceof Error && 'code' in e && /^SADAD_KEY_FINGERPRINT_/.test(String(e.code)));
        } else if (scenario === 'apply') {
          const { applyVerifiedFact } = await import('./src/ordering/payments.ts');
          await assert.rejects(applyVerifiedFact({
            orderId: ${JSON.stringify(orderId)},
            provider: 'sadad',
            reference: 'ref-1',
            amountMinor: 500,
            outcome: 'paid',
            eventKind: 'webhook',
            ourStatus: 'paid',
          }), (e) => e instanceof Error && 'code' in e && /^SADAD_KEY_FINGERPRINT_/.test(String(e.code)));
        } else if (scenario === 'reconcile') {
          const { runSadadReconcile } = await import('./src/ordering/reconcile-sadad.ts');
          await assert.rejects(runSadadReconcile(), (e) => e instanceof Error && 'code' in e && /^SADAD_KEY_FINGERPRINT_/.test(String(e.code)));
        }
      `,
      ],
      {
        encoding: "utf8",
        cwd: process.cwd(),
        env: {
          ...process.env,
          VERCEL: "",
          APP_ENV: "dev",
          CMS_DATABASE_URL: dbUrl,
          CMS_DATABASE_AUTH_TOKEN: "",
          PAYMENT_PROVIDER: "sadad",
          SADAD_MODE: "test",
          SADAD_SECRET_KEY: secretKey,
          SADAD_MERCHANT_ID: "7015085",
          SADAD_PUBLIC_ORIGIN: "https://test-dev.vercel.app",
          DEV_SADAD_ENABLED: "1",
          DEV_SADAD_MAX_MINOR: "500",
        },
      },
    );

  try {
    // 1. Peer missing: initDb allows boot when sadad_key_fp matches, while payments stay fail-closed
    const bootRes = runProbe("initDb", TEST_KEY, true);
    assert.equal(bootRes.status, 0, `initDb (peer missing): ${bootRes.stderr || bootRes.stdout}`);
    for (const scenario of ["begin", "apply", "reconcile"]) {
      const res = runProbe(scenario, TEST_KEY);
      assert.equal(res.status, 0, `${scenario} (peer missing): ${res.stderr || res.stdout}`);
    }

    // 2. Equal fingerprints
    await markTestDb(dbUrl, {
      environment: "development",
      sadadMode: "test",
      sadadKeyFp: TEST_FP,
      sadadPeerFp: TEST_FP,
    });
    for (const scenario of ["initDb", "begin", "apply", "reconcile"]) {
      const res = runProbe(scenario, TEST_KEY);
      assert.equal(res.status, 0, `${scenario} (equal fps): ${res.stderr || res.stdout}`);
    }

    // 3. Wrong key (matches peer_fp)
    await markTestDb(dbUrl, {
      environment: "development",
      sadadMode: "test",
      sadadKeyFp: TEST_FP,
      sadadPeerFp: LIVE_FP,
    });
    for (const scenario of ["initDb", "begin", "apply", "reconcile"]) {
      const res = runProbe(scenario, LIVE_KEY);
      assert.equal(res.status, 0, `${scenario} (mismatch): ${res.stderr || res.stdout}`);
    }

    // Confirm zero DB mutations happened on the order
    const verify = createClient({ url: dbUrl });
    const row = (
      await verify.execute({
        sql: "SELECT status, paid_at, last_reconciled_at FROM orders WHERE id=?",
        args: [orderId],
      })
    ).rows[0];
    const events = (
      await verify.execute({
        sql: "SELECT COUNT(*) AS n FROM payment_events WHERE order_id=?",
        args: [orderId],
      })
    ).rows[0];
    verify.close();
    assert.equal(String(row.status), "placed");
    assert.equal(row.paid_at, null);
    assert.equal(row.last_reconciled_at, null);
    assert.equal(Number(events.n), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("db:mark-env sets key_fp then peer_fp, refuses mismatches and collisions, and never echoes the raw key", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sn-mark-env-"));
  const dbUrl = `file:${dir}/mark.db`;
  await migrateTestDb(dbUrl);

  try {
    // First run via CLI: key_fp only, echoes no raw key, prints key_fp
    const first = spawnSync(process.execPath, ["--import", "tsx", "scripts/mark-env.ts"], {
      encoding: "utf8",
      cwd: process.cwd(),
      env: {
        ...process.env,
        APP_ENV: "dev",
        CMS_DATABASE_URL: dbUrl,
        CMS_DATABASE_AUTH_TOKEN: "",
        SADAD_MODE: "test",
        SADAD_SECRET_KEY: TEST_KEY,
      },
    });
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout.includes(TEST_KEY), false);
    assert.equal(first.stderr.includes(TEST_KEY), false);
    assert.match(first.stdout, new RegExp(`sadad_key_fp=${TEST_FP}`));
    assert.match(first.stdout, /peer_fp_set=false/);

    // Serving still fails closed while peer_fp is unset
    const client = createClient({ url: dbUrl });
    await assert.rejects(
      assertRuntimeIdentity(client, {
        bypassCache: true,
        databaseUrl: dbUrl,
        env: {
          APP_ENV: "dev",
          PAYMENT_PROVIDER: "sadad",
          SADAD_MODE: "test",
          SADAD_SECRET_KEY: TEST_KEY,
          SADAD_MERCHANT_ID: "7015085",
          SADAD_PUBLIC_ORIGIN: "https://test-dev.vercel.app",
        },
      }),
      { code: "SADAD_KEY_FINGERPRINT_MISSING" },
    );

    // Refuses equal hashes
    await assert.rejects(
      markEnv({
        url: dbUrl,
        appEnv: "dev",
        secretKey: TEST_KEY,
        peerFp: TEST_FP,
        sadadModeEnv: "test",
      }),
      MarkEnvRefused,
    );

    // Refuses overwriting a different environment
    await assert.rejects(
      markEnv({
        url: dbUrl,
        appEnv: "prod",
        secretKey: LIVE_KEY,
        peerFp: TEST_FP,
        sadadModeEnv: "live",
      }),
      MarkEnvRefused,
    );

    // Refuses malformed peer-fp
    await assert.rejects(
      markEnv({
        url: dbUrl,
        appEnv: "dev",
        secretKey: TEST_KEY,
        peerFp: "not-a-64-hex-hash",
        sadadModeEnv: "test",
      }),
      MarkEnvRefused,
    );

    // Second run sets peer_fp
    const second = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/mark-env.ts", "--peer-fp", LIVE_FP],
      {
        encoding: "utf8",
        cwd: process.cwd(),
        env: {
          ...process.env,
          APP_ENV: "dev",
          CMS_DATABASE_URL: dbUrl,
          CMS_DATABASE_AUTH_TOKEN: "",
          SADAD_MODE: "test",
          SADAD_SECRET_KEY: TEST_KEY,
        },
      },
    );
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /peer_fp_set=true/);

    // Now runtime identity passes
    const ok = await assertRuntimeIdentity(client, {
      bypassCache: true,
      databaseUrl: dbUrl,
      env: {
        APP_ENV: "dev",
        PAYMENT_PROVIDER: "sadad",
        SADAD_MODE: "test",
        SADAD_SECRET_KEY: TEST_KEY,
        SADAD_MERCHANT_ID: "7015085",
        SADAD_PUBLIC_ORIGIN: "https://test-dev.vercel.app",
      },
    });
    assert.equal(ok.appEnv, "dev");
    assert.equal(ok.marker.sadadPeerFp, LIVE_FP);
    client.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("db:mark-env --vercel-build is a no-op outside Vercel and writes key_fp on Vercel builds without echoing key", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sn-mark-env-vercel-"));
  const dbUrl = `file:${dir}/mark.db`;
  await migrateTestDb(dbUrl);

  try {
    const localBuild = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/mark-env.ts", "--vercel-build"],
      {
        encoding: "utf8",
        cwd: process.cwd(),
        env: {
          ...process.env,
          VERCEL: "",
          APP_ENV: "dev",
          CMS_DATABASE_URL: dbUrl,
          CMS_DATABASE_AUTH_TOKEN: "",
          SADAD_MODE: "test",
          SADAD_SECRET_KEY: TEST_KEY,
        },
      },
    );
    assert.equal(localBuild.status, 0, localBuild.stderr);
    assert.equal(localBuild.stdout.trim(), "");

    const checkLocal = createClient({ url: dbUrl });
    const beforeRows = (
      await checkLocal.execute("SELECT sadad_key_fp FROM env_marker WHERE id = 1")
    ).rows;
    checkLocal.close();
    assert.equal(beforeRows[0]?.sadad_key_fp ?? null, null);

    const vercelBuild = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/mark-env.ts", "--vercel-build"],
      {
        encoding: "utf8",
        cwd: process.cwd(),
        env: {
          ...process.env,
          VERCEL: "1",
          APP_ENV: "dev",
          CMS_DATABASE_URL: dbUrl,
          CMS_DATABASE_AUTH_TOKEN: "",
          SADAD_MODE: "test",
          SADAD_SECRET_KEY: TEST_KEY,
        },
      },
    );
    assert.equal(vercelBuild.status, 0, vercelBuild.stderr);
    assert.equal(vercelBuild.stdout.includes(TEST_KEY), false);
    assert.equal(vercelBuild.stderr.includes(TEST_KEY), false);
    assert.match(vercelBuild.stdout, new RegExp(`sadad_key_fp=${TEST_FP}`));
    assert.match(vercelBuild.stdout, /peer_fp_set=false/);

    const checkAfter = createClient({ url: dbUrl });
    const afterRow = (
      await checkAfter.execute("SELECT sadad_mode, sadad_key_fp, sadad_peer_fp FROM env_marker WHERE id = 1")
    ).rows[0];
    checkAfter.close();
    assert.equal(afterRow?.sadad_mode, "test");
    assert.equal(afterRow?.sadad_key_fp, TEST_FP);
    assert.equal(afterRow?.sadad_peer_fp, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
