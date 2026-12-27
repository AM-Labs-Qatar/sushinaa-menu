import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { sadadSignature } from "../src/ordering/vendors/sadad/signature";
import { verifySadadWebhook } from "../src/ordering/vendors/sadad/verify-webhook";
import { verifySadadCallback } from "../src/ordering/vendors/sadad/verify-callback";
import type { SadadConfig } from "../src/ordering/vendors/sadad/config";
import { PaymentModeMismatchError } from "../src/ordering/payment-gateway/errors";
import { sadadKeyFingerprint } from "../src/lib/deploy-env";
import { prepareTestDb } from "./helpers/test-db";

const liveKey = "sadad-mode-live-key-fixture-1";
const testKey = "sadad-mode-test-key-fixture-2";

const prodConfig: SadadConfig = {
  secretKey: liveKey,
  merchantId: "7015085",
  publicOrigin: "https://order.sushinaa.qa",
  website: "order.sushinaa.qa",
  callbackUrl: "https://order.sushinaa.qa/api/payments/callback",
  mode: "live",
};

const devConfig: SadadConfig = {
  secretKey: testKey,
  merchantId: "7015085",
  publicOrigin: "https://test-dev.vercel.app",
  website: "test-dev.vercel.app",
  callbackUrl: "https://test-dev.vercel.app/api/payments/callback",
  mode: "test",
};

function signWebhook(fields: Record<string, string>, secret: string) {
  return { ...fields, checksumhash: sadadSignature(secret, fields) };
}

function signCallback(fields: Record<string, string>, secret: string) {
  return { ...fields, checksumhash: sadadSignature(secret, fields) };
}

test("verifySadadWebhook and verifySadadCallback enforce signed mode flags in prod and dev", () => {
  // prod + live-flagged passes
  const prodOkWebhook = verifySadadWebhook(
    signWebhook(
      {
        websiteRefNo: "SU-1",
        txnAmount: "10.00",
        transactionStatus: "3",
        transactionNumber: "w-prod-ok",
        isTestMode: "0",
      },
      liveKey,
    ),
    prodConfig,
  );
  assert.equal(prodOkWebhook.outcome, "paid");

  const prodOkCallback = verifySadadCallback(
    signCallback(
      {
        ORDERID: "SU-1",
        TXNAMOUNT: "10.00",
        RESPCODE: "1",
        transaction_status: "3",
        transaction_number: "c-prod-ok",
        issandboxmode: "false",
      },
      liveKey,
    ),
    prodConfig,
  );
  assert.equal(prodOkCallback.outcome, "paid");

  // dev + test-flagged passes
  const devOkWebhook = verifySadadWebhook(
    signWebhook(
      {
        websiteRefNo: "SU-2",
        txnAmount: "5.00",
        transactionStatus: "3",
        transactionNumber: "w-dev-ok",
        isTestMode: "1",
      },
      testKey,
    ),
    devConfig,
  );
  assert.equal(devOkWebhook.outcome, "paid");

  const devOkCallback = verifySadadCallback(
    signCallback(
      {
        ORDERID: "SU-2",
        TXNAMOUNT: "5.00",
        RESPCODE: "1",
        transaction_status: "3",
        transaction_number: "c-dev-ok",
        issandboxmode: "true",
      },
      testKey,
    ),
    devConfig,
  );
  assert.equal(devOkCallback.outcome, "paid");

  // prod + test-flagged fails closed
  for (const keyName of ["isTestMode", "issandboxmode"] as const) {
    assert.throws(
      () =>
        verifySadadWebhook(
          signWebhook(
            {
              websiteRefNo: "SU-3",
              txnAmount: "10.00",
              transactionStatus: "3",
              transactionNumber: `w-prod-test-${keyName}`,
              [keyName]: "1",
            },
            liveKey,
          ),
          prodConfig,
        ),
      (err: unknown) =>
        err instanceof PaymentModeMismatchError &&
        err.details.attention === "mode_mismatch" &&
        err.details.event === "payment.mode_mismatch",
    );
    assert.throws(
      () =>
        verifySadadCallback(
          signCallback(
            {
              ORDERID: "SU-3",
              TXNAMOUNT: "10.00",
              RESPCODE: "1",
              transaction_status: "3",
              transaction_number: `c-prod-test-${keyName}`,
              [keyName]: "true",
            },
            liveKey,
          ),
          prodConfig,
        ),
      (err: unknown) =>
        err instanceof PaymentModeMismatchError &&
        err.details.attention === "mode_mismatch" &&
        err.details.event === "payment.mode_mismatch",
    );
  }

  // dev + live-flagged fails closed
  for (const keyName of ["isTestMode", "issandboxmode"] as const) {
    assert.throws(
      () =>
        verifySadadWebhook(
          signWebhook(
            {
              websiteRefNo: "SU-4",
              txnAmount: "5.00",
              transactionStatus: "3",
              transactionNumber: `w-dev-live-${keyName}`,
              [keyName]: "0",
            },
            testKey,
          ),
          devConfig,
        ),
      (err: unknown) =>
        err instanceof PaymentModeMismatchError &&
        err.details.attention === "live_money_in_dev" &&
        err.details.event === "payment.live_money_in_dev",
    );
    assert.throws(
      () =>
        verifySadadCallback(
          signCallback(
            {
              ORDERID: "SU-4",
              TXNAMOUNT: "5.00",
              RESPCODE: "1",
              transaction_status: "3",
              transaction_number: `c-dev-live-${keyName}`,
              [keyName]: "false",
            },
            testKey,
          ),
          devConfig,
        ),
      (err: unknown) =>
        err instanceof PaymentModeMismatchError &&
        err.details.attention === "live_money_in_dev" &&
        err.details.event === "payment.live_money_in_dev",
    );
  }

  // Webhook isTestMode: "1 = Test, any other value = Live". Missing is live in prod, rejected in dev.
  assert.equal(
    verifySadadWebhook(
      signWebhook(
        { websiteRefNo: "SU-5", txnAmount: "5.00", transactionStatus: "3" },
        liveKey,
      ),
      prodConfig,
    ).outcome,
    "paid",
  );
  assert.throws(
    () =>
      verifySadadWebhook(
        signWebhook(
          { websiteRefNo: "SU-5", txnAmount: "5.00", transactionStatus: "3" },
          testKey,
        ),
        devConfig,
      ),
    (err: unknown) =>
      err instanceof PaymentModeMismatchError &&
      err.details.attention === "live_money_in_dev",
  );
  // Callbacks carry no mode flag in real Sadad returns: missing is allowed (key-signed checksum is the identity).
  assert.equal(
    verifySadadCallback(
      signCallback(
        {
          ORDERID: "SU-5",
          TXNAMOUNT: "5.00",
          RESPCODE: "1",
          transaction_status: "3",
        },
        testKey,
      ),
      devConfig,
    ).orderId,
    "SU-5",
  );

  // unsigned flag in productdetail[0][...] never counts and fails closed as missing
  assert.throws(
    () =>
      verifySadadWebhook(
        signWebhook(
          {
            websiteRefNo: "SU-6",
            txnAmount: "5.00",
            transactionStatus: "3",
            "productdetail[0][isTestMode]": "1",
          },
          testKey,
        ),
        devConfig,
      ),
    (err: unknown) =>
      err instanceof PaymentModeMismatchError &&
      err.details.reason === "missing_mode_flag",
  );

  // tampered unsigned mode flag fails checksum BEFORE mode-flag check
  const signed = signWebhook(
    {
      websiteRefNo: "SU-7",
      txnAmount: "5.00",
      transactionStatus: "3",
      isTestMode: "1",
    },
    testKey,
  );
  assert.throws(
    () => verifySadadWebhook({ ...signed, isTestMode: "0" }, devConfig),
    (err: unknown) =>
      err instanceof Error &&
      !(err instanceof PaymentModeMismatchError) &&
      err.message === "INVALID_WEBHOOK",
  );
});

async function seedOrderForModeTest(
  dbUrl: string,
  orderId: string,
  amountMinor: number,
) {
  const client = createClient({ url: dbUrl });
  const now = new Date().toISOString();
  await client.execute({
    sql: `INSERT INTO orders (id,branch_id,status,payment_method,session_hash,idempotency_key,request_hash,snapshot,total_minor,currency,created_at,updated_at,order_number)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    args: [
      orderId,
      "down-town",
      "placed",
      "sadad",
      "sess-hash",
      `idem-${orderId}`,
      "req-hash",
      JSON.stringify({ branchId: "down-town" }),
      amountMinor,
      "QAR",
      now,
      now,
      101001,
    ],
  });
  client.close();
}

test("webhook and callback routes record payment_attention and log PR 1 events on mode mismatch without settling", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sn-mode-routes-"));
  const prodUrl = `file:${dir}/prod.db`;
  const devUrl = `file:${dir}/dev.db`;
  await prepareTestDb(prodUrl, {
    environment: "production",
    sadadMode: "live",
    sadadKeyFp: sadadKeyFingerprint(liveKey),
    sadadPeerFp: sadadKeyFingerprint(testKey),
  });
  await prepareTestDb(devUrl, {
    environment: "development",
    sadadMode: "test",
    sadadKeyFp: sadadKeyFingerprint(testKey),
    sadadPeerFp: sadadKeyFingerprint(liveKey),
  });

  const prodOrderId = "SU-00000000-0000-4000-8000-000000000011";
  const devOrderId = "SU-00000000-0000-4000-8000-000000000012";
  const prodOkId = "SU-00000000-0000-4000-8000-000000000013";
  const devOkId = "SU-00000000-0000-4000-8000-000000000014";
  await seedOrderForModeTest(prodUrl, prodOrderId, 1000);
  await seedOrderForModeTest(prodUrl, prodOkId, 1000);
  await seedOrderForModeTest(devUrl, devOrderId, 500);
  await seedOrderForModeTest(devUrl, devOkId, 500);

  const callRoute = (
    env: Record<string, string>,
    kind: "webhook" | "callback",
    payload: Record<string, string>,
  ) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
        const logs = [];
        console.warn = (m) => logs.push(String(m));
        console.error = (m) => logs.push(String(m));
        let res;
        if (${JSON.stringify(kind)} === 'webhook') {
          const { POST } = await import('./src/app/api/payments/webhook/route.ts');
          res = await POST(new Request('https://example.test/api/payments/webhook', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
            body: JSON.stringify(${JSON.stringify(payload)}),
          }));
        } else {
          const { POST } = await import('./src/app/api/payments/callback/route.ts');
          res = await POST(new Request('https://example.test/api/payments/callback', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(${JSON.stringify(payload)}).toString(),
          }));
        }
        console.log(JSON.stringify({
          status: res.status,
          location: res.headers.get('location'),
          logs: logs.flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }),
        }));
      `,
      ],
      {
        encoding: "utf8",
        cwd: process.cwd(),
        env: {
          ...process.env,
          VERCEL: "",
          CMS_DATABASE_AUTH_TOKEN: "",
          ...env,
        },
      },
    );

  try {
    const prodEnv = {
      APP_ENV: "prod",
      CMS_DATABASE_URL: prodUrl,
      PAYMENT_PROVIDER: "sadad",
      SADAD_MODE: "live",
      SADAD_SECRET_KEY: liveKey,
      SADAD_MERCHANT_ID: "7015085",
      SADAD_PUBLIC_ORIGIN: "https://order.sushinaa.qa",
    };
    const devEnv = {
      APP_ENV: "dev",
      CMS_DATABASE_URL: devUrl,
      PAYMENT_PROVIDER: "sadad",
      SADAD_MODE: "test",
      SADAD_SECRET_KEY: testKey,
      SADAD_MERCHANT_ID: "7015085",
      SADAD_PUBLIC_ORIGIN: "https://test-dev.vercel.app",
    };

    // prod + test-flagged webhook -> 200 ack (Sadad docs), mode_mismatch, payment.mode_mismatch, not paid
    const prodWebhookFail = callRoute(
      prodEnv,
      "webhook",
      signWebhook(
        {
          websiteRefNo: prodOrderId,
          txnAmount: "10.00",
          transactionStatus: "3",
          transactionNumber: "w-mismatch-1",
          isTestMode: "1",
        },
        liveKey,
      ),
    );
    assert.equal(prodWebhookFail.status, 0, prodWebhookFail.stderr);
    const prodRes = JSON.parse(
      prodWebhookFail.stdout.trim().split("\n").at(-1)!,
    ) as {
      status: number;
      logs: Array<{ event: string }>;
    };
    assert.equal(prodRes.status, 200);
    assert.ok(prodRes.logs.some((l) => l.event === "payment.mode_mismatch"));

    // dev + live-flagged callback -> pay=received, live_money_in_dev, payment.live_money_in_dev, not paid
    const devCallbackFail = callRoute(
      devEnv,
      "callback",
      signCallback(
        {
          ORDERID: devOrderId,
          TXNAMOUNT: "5.00",
          RESPCODE: "1",
          transaction_status: "3",
          transaction_number: "c-mismatch-1",
          issandboxmode: "0",
        },
        testKey,
      ),
    );
    assert.equal(devCallbackFail.status, 0, devCallbackFail.stderr);
    const devRes = JSON.parse(
      devCallbackFail.stdout.trim().split("\n").at(-1)!,
    ) as {
      status: number;
      location: string;
      logs: Array<{ event: string }>;
    };
    assert.equal(devRes.status, 200);
    assert.match(devRes.location, /\/down-town\/order\?pay=received&order=/);
    assert.ok(devRes.logs.some((l) => l.event === "payment.live_money_in_dev"));

    // prod + live-flagged and dev + test-flagged settle normally
    const prodOk = callRoute(
      prodEnv,
      "webhook",
      signWebhook(
        {
          websiteRefNo: prodOkId,
          txnAmount: "10.00",
          transactionStatus: "3",
          transactionNumber: "w-prod-settle",
          isTestMode: "0",
        },
        liveKey,
      ),
    );
    assert.equal(prodOk.status, 0, prodOk.stderr);
    assert.equal(
      JSON.parse(prodOk.stdout.trim().split("\n").at(-1)!).status,
      200,
    );

    const devOk = callRoute(
      devEnv,
      "callback",
      signCallback(
        {
          ORDERID: devOkId,
          TXNAMOUNT: "5.00",
          RESPCODE: "1",
          transaction_status: "3",
          transaction_number: "c-dev-settle",
          issandboxmode: "1",
        },
        testKey,
      ),
    );
    assert.equal(devOk.status, 0, devOk.stderr);
    assert.match(
      JSON.parse(devOk.stdout.trim().split("\n").at(-1)!).location,
      /\/down-town\/order\?paid=/,
    );

    const prodDb = createClient({ url: prodUrl });
    const prodRow = (
      await prodDb.execute({
        sql: "SELECT status, paid_at, payment_attention FROM orders WHERE id=?",
        args: [prodOrderId],
      })
    ).rows[0];
    const prodOkRow = (
      await prodDb.execute({
        sql: "SELECT status, paid_at, payment_attention FROM orders WHERE id=?",
        args: [prodOkId],
      })
    ).rows[0];
    prodDb.close();
    assert.equal(String(prodRow.status), "placed");
    assert.equal(prodRow.paid_at, null);
    assert.equal(String(prodRow.payment_attention), "mode_mismatch");
    assert.equal(String(prodOkRow.status), "paid");
    assert.ok(prodOkRow.paid_at);

    const devDb = createClient({ url: devUrl });
    const devRow = (
      await devDb.execute({
        sql: "SELECT status, paid_at, payment_attention FROM orders WHERE id=?",
        args: [devOrderId],
      })
    ).rows[0];
    const devOkRow = (
      await devDb.execute({
        sql: "SELECT status, paid_at, payment_attention FROM orders WHERE id=?",
        args: [devOkId],
      })
    ).rows[0];
    devDb.close();
    assert.equal(String(devRow.status), "placed");
    assert.equal(devRow.paid_at, null);
    assert.equal(String(devRow.payment_attention), "live_money_in_dev");
    assert.equal(String(devOkRow.status), "paid");
    assert.ok(devOkRow.paid_at);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
