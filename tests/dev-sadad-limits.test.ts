import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { menuSchema } from "../src/cms/schema";
import { assertRuntimeIdentity } from "../src/cms/env-guard";
import { sadadKeyFingerprint } from "../src/lib/deploy-env";
import { prepareTestDb } from "./helpers/test-db";

const devTestKey = "dev-limits-test-key-fixture-1";
const devPeerKey = "dev-limits-peer-key-fixture-2";

async function setupDevOrder(totalMinor: number) {
  const dir = mkdtempSync(join(tmpdir(), "sn-dev-limits-"));
  const dbUrl = `file:${dir}/dev.db`;
  await prepareTestDb(dbUrl, {
    environment: "development",
    sadadMode: "test",
    sadadKeyFp: sadadKeyFingerprint(devTestKey),
    sadadPeerFp: sadadKeyFingerprint(devPeerKey),
  });

  const menu = menuSchema.parse(
    JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
  );
  const openMenu = {
    ...menu,
    branches: menu.branches.map((branch) => ({
      ...branch,
      hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
    })),
  };

  const client = createClient({ url: dbUrl });
  const orderId = "SU-00000000-0000-4000-8000-000000000021";
  const session = "dev-limits-session";
  const { createHash } = await import("node:crypto");
  const sessionHash = createHash("sha256").update(session).digest("hex");
  const now = new Date().toISOString();
  await client.execute({
    sql: "INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)",
    args: [JSON.stringify(openMenu)],
  });
  await client.execute({
    sql: `INSERT INTO orders (id,branch_id,status,payment_method,session_hash,idempotency_key,request_hash,snapshot,total_minor,currency,customer_phone,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    args: [
      orderId,
      "down-town",
      "placed",
      "sadad",
      sessionHash,
      "idem-dev-limit",
      "req-dev-limit",
      JSON.stringify({ branchId: "down-town" }),
      totalMinor,
      "QAR",
      "97455551234",
      now,
      now,
    ],
  });
  client.close();
  return { dir, dbUrl, orderId, session };
}

function runBegin(
  dbUrl: string,
  orderId: string,
  session: string,
  envOverrides: Record<string, string | undefined>,
) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VERCEL: "",
    APP_ENV: "dev",
    CMS_DATABASE_URL: dbUrl,
    CMS_DATABASE_AUTH_TOKEN: "",
    PAYMENT_PROVIDER: "sadad",
    SADAD_MODE: "test",
    SADAD_SECRET_KEY: devTestKey,
    SADAD_MERCHANT_ID: "7015085",
    SADAD_PUBLIC_ORIGIN: "https://test-dev.vercel.app",
    DEV_SADAD_ENABLED: "1",
    DEV_SADAD_MAX_MINOR: "500",
    ...envOverrides,
  };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete env[k];
  }
  return spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
      import { beginHostedCheckout } from './src/ordering/checkout/begin-payment.ts';
      try {
        const launch = await beginHostedCheckout(${JSON.stringify(orderId)}, ${JSON.stringify(session)});
        console.log(JSON.stringify({ ok: true, action: launch.action, amount: launch.fields.TXN_AMOUNT }));
      } catch (err) {
        console.log(JSON.stringify({ ok: false, code: err instanceof Error ? err.message : 'ERR' }));
      }
    `,
    ],
    { encoding: "utf8", cwd: process.cwd(), env },
  );
}

test("dev Sadad limits refuse flag off, cap unset, over cap, and .sushinaa.qa origin before launch", async () => {
  const { dir, dbUrl, orderId, session } = await setupDevOrder(600);
  try {
    // 1. DEV_SADAD_ENABLED off / unset
    for (const enabled of [undefined, "0", "true"]) {
      const res = runBegin(dbUrl, orderId, session, {
        DEV_SADAD_ENABLED: enabled,
        DEV_SADAD_MAX_MINOR: "1000",
      });
      assert.equal(res.status, 0, res.stderr);
      const out = JSON.parse(res.stdout.trim()) as {
        ok: boolean;
        code: string;
      };
      assert.equal(out.ok, false);
      assert.equal(out.code, "DEV_SADAD_DISABLED");
    }

    // 2. DEV_SADAD_MAX_MINOR unset / invalid
    for (const cap of [undefined, "", "0", "-5", "5.00", "abc"]) {
      const res = runBegin(dbUrl, orderId, session, {
        DEV_SADAD_ENABLED: "1",
        DEV_SADAD_MAX_MINOR: cap,
      });
      assert.equal(res.status, 0, res.stderr);
      const out = JSON.parse(res.stdout.trim()) as {
        ok: boolean;
        code: string;
      };
      assert.equal(out.ok, false);
      assert.equal(out.code, "DEV_SADAD_MAX_MINOR_REQUIRED");
    }

    // 3. Order total (600) > DEV_SADAD_MAX_MINOR (500)
    const overCap = runBegin(dbUrl, orderId, session, {
      DEV_SADAD_ENABLED: "1",
      DEV_SADAD_MAX_MINOR: "500",
    });
    assert.equal(overCap.status, 0, overCap.stderr);
    const overOut = JSON.parse(overCap.stdout.trim()) as {
      ok: boolean;
      code: string;
    };
    assert.equal(overOut.ok, false);
    assert.equal(overOut.code, "DEV_SADAD_CAP_EXCEEDED");

    // 4. .sushinaa.qa origin on APP_ENV=dev refused at startup AND before launch
    const client = createClient({ url: dbUrl });
    await assert.rejects(
      assertRuntimeIdentity(client, {
        bypassCache: true,
        databaseUrl: dbUrl,
        env: {
          APP_ENV: "dev",
          PAYMENT_PROVIDER: "sadad",
          SADAD_MODE: "test",
          SADAD_SECRET_KEY: devTestKey,
          SADAD_MERCHANT_ID: "7015085",
          SADAD_PUBLIC_ORIGIN: "https://order.sushinaa.qa",
        },
      }),
      /SADAD_ORIGIN_MISMATCH/,
    );
    client.close();

    const originRefused = runBegin(dbUrl, orderId, session, {
      SADAD_PUBLIC_ORIGIN: "https://order.sushinaa.qa",
      DEV_SADAD_ENABLED: "1",
      DEV_SADAD_MAX_MINOR: "1000",
    });
    assert.equal(originRefused.status, 0, originRefused.stderr);
    assert.equal(JSON.parse(originRefused.stdout.trim()).ok, false);

    // Zero launch payment_events written during any refused attempt
    const verify = createClient({ url: dbUrl });
    const launches = (
      await verify.execute({
        sql: "SELECT COUNT(*) AS n FROM payment_events WHERE order_id=? AND kind='launch'",
        args: [orderId],
      })
    ).rows[0];
    verify.close();
    assert.equal(Number(launches.n), 0);

    // 5. Valid flag + cap + .vercel.app / localhost origin succeeds
    for (const origin of [
      "https://test-dev.vercel.app",
      "http://localhost:3005",
    ]) {
      const ok = runBegin(dbUrl, orderId, session, {
        SADAD_PUBLIC_ORIGIN: origin,
        DEV_SADAD_ENABLED: "1",
        DEV_SADAD_MAX_MINOR: "600",
      });
      assert.equal(ok.status, 0, ok.stderr);
      const out = JSON.parse(ok.stdout.trim()) as {
        ok: boolean;
        action: string;
        amount: string;
      };
      assert.equal(out.ok, true);
      assert.equal(out.action, "https://sadadqa.com/webpurchase");
      assert.equal(out.amount, "6.00");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
