/**
 * Break-it tests for Sadad doc compliance (Web Checkout 2.1) against the real
 * 2 Dec 2026 prod field shapes. Fake keys, fake ids, local scratch DB only.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { sadadSignature } from "../src/ordering/vendors/sadad/signature";
import { verifySadadCallback } from "../src/ordering/vendors/sadad/verify-callback";
import { verifySadadWebhook } from "../src/ordering/vendors/sadad/verify-webhook";
import type { SadadConfig } from "../src/ordering/vendors/sadad/config";
import { PaymentModeMismatchError } from "../src/ordering/payment-gateway/errors";
import { sadadKeyFingerprint } from "../src/lib/deploy-env";
import { prepareTestDb } from "./helpers/test-db";

const liveKey = "doc-compliance-live-key-fixture";
const testKey = "doc-compliance-test-key-fixture";

const liveConfig: SadadConfig = {
  secretKey: liveKey,
  merchantId: "7000001",
  publicOrigin: "https://order.sushinaa.qa",
  website: "order.sushinaa.qa",
  callbackUrl: "https://order.sushinaa.qa/api/payments/callback",
  mode: "live",
};
const testConfig: SadadConfig = {
  ...liveConfig,
  secretKey: testKey,
  mode: "test",
};

function sign(fields: Record<string, string>, secret: string) {
  return { ...fields, checksumhash: sadadSignature(secret, fields) };
}

/** Field set of Sadad's real prod browser return on 2 Dec (no issandboxmode). Values are fake. */
function prodCallbackFields(orderId: string, amount: string, txn: string) {
  return {
    MID: "7000001",
    ORDERID: orderId,
    RESPCODE: "1",
    RESPMSG: "Txn Success",
    STATUS: "TXN_SUCCESS",
    TXNAMOUNT: amount,
    transaction_number: txn,
    transaction_status: "3",
    website_ref_no: orderId,
  };
}

let dir: string;
let liveUrl: string;
const liveEnv = () => ({
  APP_ENV: "prod",
  CMS_DATABASE_URL: liveUrl,
  PAYMENT_PROVIDER: "sadad",
  SADAD_MODE: "live",
  SADAD_SECRET_KEY: liveKey,
  SADAD_MERCHANT_ID: "7000001",
  SADAD_PUBLIC_ORIGIN: "https://order.sushinaa.qa",
});

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sn-sadad-docs-"));
  liveUrl = `file:${dir}/live.db`;
  await prepareTestDb(liveUrl, {
    environment: "production",
    sadadMode: "live",
    sadadKeyFp: sadadKeyFingerprint(liveKey),
    sadadPeerFp: sadadKeyFingerprint(testKey),
  });
});
after(() => rmSync(dir, { recursive: true, force: true }));

let orderSeq = 0;
async function seedOrder(amountMinor: number) {
  orderSeq += 1;
  const id = `SU-00000000-0000-4000-8000-${String(orderSeq).padStart(12, "0")}`;
  const client = createClient({ url: liveUrl });
  const now = new Date().toISOString();
  await client.execute({
    sql: `INSERT INTO orders (id,branch_id,status,payment_method,session_hash,idempotency_key,request_hash,snapshot,total_minor,currency,created_at,updated_at,order_number)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    args: [
      id,
      "down-town",
      "placed",
      "sadad",
      "sess-hash",
      `idem-${id}`,
      "req-hash",
      JSON.stringify({ branchId: "down-town" }),
      amountMinor,
      "QAR",
      now,
      now,
      200000 + orderSeq,
    ],
  });
  client.close();
  return id;
}

async function orderRow(id: string) {
  const client = createClient({ url: liveUrl });
  const row = (
    await client.execute({
      sql: "SELECT status, paid_at, payment_attention FROM orders WHERE id=?",
      args: [id],
    })
  ).rows[0];
  const events = (
    await client.execute({
      sql: "SELECT kind FROM payment_events WHERE order_id=?",
      args: [id],
    })
  ).rows.map((r) => String(r.kind));
  client.close();
  return {
    status: String(row.status),
    paidAt: row.paid_at,
    attention: row.payment_attention,
    events,
  };
}

type RouteCall = {
  kind: "webhook" | "callback";
  payload: Record<string, unknown>;
};
type RouteResult = { status: number; location: string | null; body: string };

/** Runs route handlers in a child process (fresh module env per deployment mode). */
function callRoutes(
  env: Record<string, string>,
  calls: RouteCall[],
): RouteResult[] {
  const run = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
    const logs = []; const log = console.log;
    for (const k of ['log', 'info', 'warn', 'error']) console[k] = (m) => logs.push(String(m));
    const { POST: webhook } = await import('./src/app/api/payments/webhook/route.ts');
    const { POST: callback } = await import('./src/app/api/payments/callback/route.ts');
    const out = [];
    for (const call of ${JSON.stringify(calls)}) {
      const res = call.kind === 'webhook'
        ? await webhook(new Request('https://order.sushinaa.qa/api/payments/webhook', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.77' },
            body: JSON.stringify(call.payload),
          }))
        : await callback(new Request('https://order.sushinaa.qa/api/payments/callback', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(call.payload).toString(),
          }));
      out.push({ status: res.status, location: res.headers.get('location'), body: await res.text() });
    }
    log(JSON.stringify({ out, logs }));
  `,
    ],
    {
      encoding: "utf8",
      cwd: process.cwd(),
      env: { ...process.env, VERCEL: "", CMS_DATABASE_AUTH_TOKEN: "", ...env },
    },
  );
  assert.equal(run.status, 0, run.stderr);
  const parsed = JSON.parse(run.stdout.trim().split("\n").at(-1)!) as {
    out: RouteResult[];
    logs: string[];
  };
  if (process.env.DEBUG_ROUTES)
    process.stdout.write(parsed.logs.join("\n") + "\n");
  return parsed.out;
}

// Fix 1: real Sadad browser returns carry no issandboxmode.
test("live callback with the real 2 Dec field set (no issandboxmode) settles and redirects to paid", async () => {
  const id = await seedOrder(26700);
  const [res] = callRoutes(liveEnv(), [
    {
      kind: "callback",
      payload: sign(prodCallbackFields(id, "267.00", "SD-FAKE-0001"), liveKey),
    },
  ]);
  assert.equal(res.status, 200);
  assert.match(res.location ?? "", /\/down-town\/order\?paid=/);
  const row = await orderRow(id);
  assert.equal(row.status, "paid");
  assert.ok(row.paidAt);
  assert.equal(row.attention, null);
  assert.ok(!row.events.includes("mode_mismatch"));
});

test("callback without a mode flag verifies in live and test mode; an explicit contrary flag still rejects", () => {
  assert.equal(
    verifySadadCallback(
      sign(prodCallbackFields("SU-a", "10.00", "SD-A"), liveKey),
      liveConfig,
    ).outcome,
    "paid",
  );
  assert.equal(
    verifySadadCallback(
      sign(prodCallbackFields("SU-b", "10.00", "SD-B"), testKey),
      testConfig,
    ).outcome,
    "paid",
  );
  assert.throws(
    () =>
      verifySadadCallback(
        sign(
          {
            ...prodCallbackFields("SU-c", "10.00", "SD-C"),
            issandboxmode: "1",
          },
          liveKey,
        ),
        liveConfig,
      ),
    (err: unknown) =>
      err instanceof PaymentModeMismatchError &&
      err.details.reason === "test_flag_in_prod",
  );
  assert.throws(
    () =>
      verifySadadCallback(
        sign(
          {
            ...prodCallbackFields("SU-d", "10.00", "SD-D"),
            issandboxmode: "0",
          },
          testKey,
        ),
        testConfig,
      ),
    (err: unknown) =>
      err instanceof PaymentModeMismatchError &&
      err.details.reason === "live_flag_in_dev",
  );
  // A sandbox-signed return never verifies against the live key, flag or no flag.
  assert.throws(
    () =>
      verifySadadCallback(
        sign(prodCallbackFields("SU-e", "10.00", "SD-E"), testKey),
        liveConfig,
      ),
    /INVALID_CALLBACK/,
  );
});

// Fix 2: webhook isTestMode per docs: "1 = Test, any other value = Live".
function webhookFields(
  orderId: string,
  amount: number,
  txn: string,
  flag?: unknown,
) {
  const raw: Record<string, unknown> = {
    websiteRefNo: orderId,
    txnAmount: amount,
    transactionStatus: 3,
    transactionNumber: txn,
  };
  if (flag !== undefined) raw.isTestMode = flag;
  return raw;
}
function signRaw(raw: Record<string, unknown>, secret: string) {
  const asStrings = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, String(v)]),
  );
  return { ...raw, checksumhash: sadadSignature(secret, asStrings) };
}

test('live webhook with isTestMode 0, "0", another value or missing verifies; 1 or true is rejected', () => {
  for (const flag of [0, "0", "false", "2", undefined]) {
    const fact = verifySadadWebhook(
      signRaw(
        webhookFields("SU-w1", 10, `SD-W1-${String(flag)}`, flag),
        liveKey,
      ),
      liveConfig,
    );
    assert.equal(fact.outcome, "paid", String(flag));
  }
  for (const flag of [1, "1", true, "true"]) {
    assert.throws(
      () =>
        verifySadadWebhook(
          signRaw(webhookFields("SU-w2", 10, "SD-W2", flag), liveKey),
          liveConfig,
        ),
      (err: unknown) =>
        err instanceof PaymentModeMismatchError &&
        err.details.attention === "mode_mismatch",
      String(flag),
    );
  }
});

test("test-mode webhook requires isTestMode 1; 0 or missing is rejected", () => {
  assert.equal(
    verifySadadWebhook(
      signRaw(webhookFields("SU-w3", 5, "SD-W3", 1), testKey),
      testConfig,
    ).outcome,
    "paid",
  );
  for (const flag of [0, "0", undefined]) {
    assert.throws(
      () =>
        verifySadadWebhook(
          signRaw(webhookFields("SU-w4", 5, "SD-W4", flag), testKey),
          testConfig,
        ),
      (err: unknown) =>
        err instanceof PaymentModeMismatchError &&
        err.details.attention === "live_money_in_dev",
      String(flag),
    );
  }
});

test("live webhook without isTestMode settles the order through the route", async () => {
  const id = await seedOrder(1500);
  callRoutes(liveEnv(), [
    {
      kind: "webhook",
      payload: signRaw(webhookFields(id, 15, "SD-FAKE-0002"), liveKey),
    },
  ]);
  const row = await orderRow(id);
  assert.equal(row.status, "paid");
  assert.equal(row.attention, null);
});

// Fix 3: Sadad requires HTTP 200 {"status":"success"} for every webhook; non-200 makes it retry.
test("webhook answers 200 ack for a bad checksum, a mode mismatch and a duplicate, without acting on them", async () => {
  const bad = await seedOrder(1000);
  const mismatch = await seedOrder(1000);
  const dup = await seedOrder(1000);
  const valid = signRaw(webhookFields(dup, 10, "SD-FAKE-DUP", 0), liveKey);
  const results = callRoutes(liveEnv(), [
    {
      kind: "webhook",
      payload: {
        ...webhookFields(bad, 10, "SD-FAKE-BAD", 0),
        checksumhash: "f".repeat(64),
      },
    },
    {
      kind: "webhook",
      payload: signRaw(webhookFields(mismatch, 10, "SD-FAKE-MM", 1), liveKey),
    },
    { kind: "webhook", payload: valid },
    { kind: "webhook", payload: valid },
  ]);
  for (const res of results) {
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { status: "success" });
  }
  const badRow = await orderRow(bad);
  assert.equal(badRow.status, "placed");
  assert.deepEqual(badRow.events, []);
  const mmRow = await orderRow(mismatch);
  assert.equal(mmRow.status, "placed");
  assert.equal(mmRow.attention, "mode_mismatch");
  const dupRow = await orderRow(dup);
  assert.equal(dupRow.status, "paid");
  assert.equal(dupRow.events.filter((k) => k === "settled").length, 1);
});

test("61 valid webhooks from one Sadad IP within 15 minutes are all processed", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 61; i++) ids.push(await seedOrder(500));
  const results = callRoutes(
    liveEnv(),
    ids.map((id, i) => ({
      kind: "webhook" as const,
      payload: signRaw(webhookFields(id, 5, `SD-FAKE-R${i}`, 0), liveKey),
    })),
  );
  assert.ok(results.every((res) => res.status === 200));
  const client = createClient({ url: liveUrl });
  const paid = (
    await client.execute({
      sql: `SELECT COUNT(*) AS n FROM orders WHERE id IN (${ids.map(() => "?").join(",")}) AND status='paid'`,
      args: ids,
    })
  ).rows[0];
  client.close();
  assert.equal(Number(paid.n), 61);
});

// Fix 4: docs describe an uppercase hex signature and compare case-insensitively.
test("an uppercase checksumhash with the right digest verifies; a wrong digest still fails", () => {
  const fields = prodCallbackFields("SU-u1", "10.00", "SD-U1");
  const upper = {
    ...fields,
    checksumhash: sadadSignature(liveKey, fields).toUpperCase(),
  };
  assert.equal(verifySadadCallback(upper, liveConfig).outcome, "paid");
  const webhook = webhookFields("SU-u2", 10, "SD-U2", 0);
  const signedWebhook = signRaw(webhook, liveKey);
  assert.equal(
    verifySadadWebhook(
      {
        ...signedWebhook,
        checksumhash: signedWebhook.checksumhash.toUpperCase(),
      },
      liveConfig,
    ).outcome,
    "paid",
  );
  const wrong = sadadSignature(testKey, fields).toUpperCase();
  assert.throws(
    () => verifySadadCallback({ ...fields, checksumhash: wrong }, liveConfig),
    /INVALID_CALLBACK/,
  );
});

// Fix 5: without transaction_status the callback outcome is unknown, so it is processing (never paid or failed).
test("callback with RESPCODE but no transaction_status maps to processing, never paid or failed", () => {
  for (const code of ["400", "402", "1", "810"]) {
    const { transaction_status: _drop, ...fields } = {
      ...prodCallbackFields("SU-r1", "10.00", `SD-R-${code}`),
      RESPCODE: code,
    };
    void _drop;
    const fact = verifySadadCallback(sign(fields, liveKey), liveConfig);
    assert.equal(fact.ourStatus, "processing", code);
    assert.notEqual(fact.outcome, "paid", code);
  }
  assert.equal(
    verifySadadCallback(
      sign(prodCallbackFields("SU-r2", "10.00", "SD-R-OK"), liveKey),
      liveConfig,
    ).outcome,
    "paid",
  );
});
