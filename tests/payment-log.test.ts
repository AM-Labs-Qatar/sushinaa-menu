import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  callbackHost,
  loggedModeValue,
  paymentLog,
  sadadCallbackFields,
  sadadWebhookFields,
} from "../src/ordering/payment-log";
import { prepareTestSadadDb } from "./helpers/test-db";

test("callbackHost extracts host without leaking path", () => {
  assert.equal(
    callbackHost(
      "https://test-dev-abu-iqbal-projects.vercel.app/api/payments/callback",
    ),
    "test-dev-abu-iqbal-projects.vercel.app",
  );
  assert.equal(callbackHost("not-a-url"), "invalid");
});

test("paymentLog writes a single JSON object with channel payment", () => {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (msg: string) => {
    lines.push(String(msg));
  };
  try {
    paymentLog("info", {
      event: "checkout.launch",
      orderId: "SU-1",
      website: "example.com",
    });
  } finally {
    console.warn = original;
  }
  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]!) as {
    channel: string;
    event: string;
    orderId: string;
    level: string;
  };
  assert.equal(parsed.channel, "payment");
  assert.equal(parsed.level, "info");
  assert.equal(parsed.event, "checkout.launch");
  assert.equal(parsed.orderId, "SU-1");
});

test("sadadCallbackFields keeps short gateway text and no other keys", () => {
  const fields = sadadCallbackFields({
    RESPCODE: "2",
    STATUS: " TXN_FAILURE ",
    RESPMSG: `Card declined ${"x".repeat(120)}`,
    checksumhash: "secret-hash",
    secret: "sadad-secret",
  });
  assert.deepEqual(Object.keys(fields).sort(), [
    "gatewayStatus",
    "respCode",
    "respMsg",
  ]);
  assert.equal(fields.respCode, "2");
  assert.equal(fields.gatewayStatus, "TXN_FAILURE");
  assert.equal(fields.respMsg?.length, 80);
  assert.equal(fields.respMsg?.startsWith("Card declined"), true);
  assert.equal(JSON.stringify(fields).includes("secret"), false);
  assert.equal(sadadCallbackFields({ RESPMSG: " \n\t " }).respMsg, undefined);
  assert.equal(
    sadadCallbackFields({ transaction_status: "2" }).gatewayStatus,
    "2",
  );
});

test("loggedModeValue keeps at most 8 characters and drops blanks", () => {
  assert.equal(loggedModeValue(" true "), "true");
  assert.equal(loggedModeValue("sandbox-mode"), "sandbox-");
  assert.equal(loggedModeValue(" \n\t "), undefined);
  assert.equal(loggedModeValue(undefined), undefined);
});

test("webhook.received and callback.received log the clipped sandbox flag and nothing else from it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sushinaa-paylog-"));
  const dbUrl = `file:${dir}/menu.db`;
  const testSecret = "test-secret-key";
  await prepareTestSadadDb(dbUrl, testSecret);
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
    const lines = [];
    console.warn = (msg) => lines.push(String(msg));
    console.error = (msg) => lines.push(String(msg));
    const webhook = await import('./src/app/api/payments/webhook/route.ts');
    const callback = await import('./src/app/api/payments/callback/route.ts');
    await webhook.POST(new Request('http://localhost/api/payments/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.8' },
      body: JSON.stringify({ isTestMode: 'YES-AND-MORE', transactionStatus: '3', checksumhash: 'secret-hash', websiteRefNo: 'SU-1' }),
    }));
    await webhook.POST(new Request('http://localhost/api/payments/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
      body: JSON.stringify({ transactionStatus: '3', checksumhash: 'secret-hash', websiteRefNo: 'SU-2' }),
    }));
    await callback.POST(new Request('http://localhost/api/payments/callback', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ issandboxmode: 'sandbox-mode', ORDERID: 'SU-1', RESPCODE: '1', checksumhash: 'secret-hash' }).toString(),
    }));
    await callback.POST(new Request('http://localhost/api/payments/callback', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ORDERID: 'SU-2', RESPCODE: '1', checksumhash: 'secret-hash' }).toString(),
    }));
    const events = lines.flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
    console.log(JSON.stringify(events.filter((event) => event.channel === 'payment' && String(event.event).endsWith('.received'))));
  `,
    ],
    {
      encoding: "utf8",
      cwd: process.cwd(),
      timeout: 20000,
      env: {
        ...process.env,
        VERCEL: "",
        VERCEL_ENV: "preview",
        APP_ENV: "local",
        CMS_DATABASE_URL: dbUrl,
        CMS_DATABASE_AUTH_TOKEN: "",
        PAYMENT_PROVIDER: "sadad",
        SADAD_SECRET_KEY: testSecret,
        SADAD_MERCHANT_ID: "test-merchant",
        SADAD_PUBLIC_ORIGIN: "https://test-dev.example",
        SADAD_MODE: "test",
      },
    },
  );
  rmSync(dir, { recursive: true, force: true });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const received = JSON.parse(result.stdout) as {
    event: string;
    isTestMode?: string;
    issandboxmode?: string;
  }[];
  const webhookHit = received.find(
    (event) => event.event === "webhook.received" && event.isTestMode,
  );
  const webhookMiss = received.find(
    (event) =>
      event.event === "webhook.received" && event.isTestMode === undefined,
  );
  const callbackHit = received.find(
    (event) => event.event === "callback.received" && event.issandboxmode,
  );
  const callbackMiss = received.find(
    (event) =>
      event.event === "callback.received" && event.issandboxmode === undefined,
  );
  assert.equal(webhookHit?.isTestMode, "YES-AND-");
  assert.ok(webhookMiss);
  assert.equal("isTestMode" in (webhookMiss ?? {}), false);
  assert.equal(callbackHit?.issandboxmode, "sandbox-");
  assert.ok(callbackMiss);
  assert.equal("issandboxmode" in (callbackMiss ?? {}), false);
  assert.equal(result.stdout.includes("secret-hash"), false);
  assert.equal(
    received.some(
      (event) =>
        event.event !== "webhook.received" &&
        event.event !== "callback.received",
    ),
    false,
  );
});

test("sadadWebhookFields maps message and transactionStatus", () => {
  const fields = sadadWebhookFields({
    message: "failed",
    transactionStatus: "2",
    checksumhash: "secret-hash",
  });
  assert.deepEqual(Object.keys(fields).sort(), ["gatewayStatus", "respMsg"]);
  assert.equal(fields.gatewayStatus, "2");
  assert.equal(fields.respMsg, "failed");
  assert.equal(JSON.stringify(fields).includes("secret"), false);
});
