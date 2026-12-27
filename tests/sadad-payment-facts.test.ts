import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { menuSchema } from "../src/cms/schema";
import { checkoutSchema } from "../src/ordering/checkout/validation";
import { quoteOrder } from "../src/ordering/checkout/quote";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import type { VerifiedPaymentFact } from "../src/ordering/payment-gateway/types";
import { sadadSignature } from "../src/ordering/vendors/sadad/signature";
import { verifySadadWebhook } from "../src/ordering/vendors/sadad/verify-webhook";
import { majorToMinor } from "../src/ordering/vendors/sadad/map-status";
import type { SadadConfig } from "../src/ordering/vendors/sadad/config";
import { callbackReturnKind } from "../src/ordering/payment-return";
import {
  SADAD_PAYMENT_EXPIRY_MS,
  SADAD_STUCK_ALERT_AGE_MS,
} from "../src/ordering/payment-windows";
import { prepareTestSadadDb } from "./helpers/test-db";

const secret = "payment-facts-test-secret";
const sadadConfig: SadadConfig = {
  secretKey: secret,
  merchantId: "7015085",
  publicOrigin: "https://example.test",
  website: "example.test",
  callbackUrl: "https://example.test/api/payments/callback",
  mode: "test",
};

describe("majorToMinor strict parse", () => {
  test("rejects scientific notation, negatives, NaN, empty, and excess decimals", () => {
    assert.equal(majorToMinor("1e3"), null);
    assert.equal(majorToMinor("-1"), null);
    assert.equal(majorToMinor(-5), null);
    assert.equal(majorToMinor(""), null);
    assert.equal(majorToMinor("   "), null);
    assert.equal(majorToMinor("12.345"), null);
    assert.equal(majorToMinor("NaN"), null);
    assert.equal(majorToMinor(Number.NaN), null);
  });

  test("accepts plain major amounts with up to two decimals", () => {
    assert.equal(majorToMinor("12.34"), 1234);
    assert.equal(majorToMinor("10"), 1000);
    assert.equal(majorToMinor(10.5), 1050);
  });
});

describe("payment return", () => {
  test("paid fact with AMOUNT_MISMATCH returns received, not failed", () => {
    assert.equal(
      callbackReturnKind("paid", { applied: false, reason: "AMOUNT_MISMATCH" }),
      "received",
    );
  });
});

describe(
  "sadad verified facts, late payment and the stuck alert",
  { concurrency: false },
  () => {
    let dir: string;
    let repository: typeof import("../src/ordering/checkout/repository");
    let payments: typeof import("../src/ordering/payments");
    let ledger: typeof import("../src/ordering/ledger");
    let db: (typeof import("../src/cms/db"))["db"];
    const menu = menuSchema.parse(
      JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
    );
    const when = new Date("2026-12-07T12:00:00+03:00");
    const dish = menu.dishes.find(
      (item) =>
        item.channels.pickup.visible &&
        item.channels.pickup.available &&
        item.kind.type === "simple",
    )!;
    const input = checkoutSchema.parse({
      branchId: "down-town",
      customer: {
        name: "Payment facts guest",
        phone: "97455551234",
        brand: "toyota",
        plate: "Q123456",
        colour: "silver",
        car: "test car",
        instructions: "",
      },
      lines: [
        {
          dishId: dish.id,
          selection: defaultSelection(dish),
          quantity: 1,
          note: "",
          expectedUnitMinor: Math.round(
            unitPrice(dish, defaultSelection(dish)) * 100,
          ),
        },
      ],
    });

    before(async () => {
      dir = mkdtempSync(join(tmpdir(), "sn-sadad-facts-"));
      process.env.CMS_DATABASE_URL = `file:${dir}/orders.db`;
      process.env.CMS_DATABASE_AUTH_TOKEN = "";
      process.env.VERCEL = "";
      process.env.VERCEL_ENV = "preview";
      process.env.PAYMENT_PROVIDER = "sadad";
      process.env.SADAD_SECRET_KEY = secret;
      process.env.SADAD_MERCHANT_ID = "7015085";
      process.env.SADAD_PUBLIC_ORIGIN = "https://example.test";
      process.env.SADAD_MODE = "test";
      delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
      await prepareTestSadadDb(process.env.CMS_DATABASE_URL, secret);
      repository = await import("../src/ordering/checkout/repository");
      payments = await import("../src/ordering/payments");
      ledger = await import("../src/ordering/ledger");
      ({ db } = await import("../src/cms/db"));
      await repository.initOrders();
    });
    after(() => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });

    async function placeSadad() {
      const snap = await quoteOrder(input, menu, when);
      return repository.persistPendingOrder(
        randomUUID(),
        randomUUID(),
        repository.checkoutRequestHash(input, "sadad"),
        snap,
        1,
        "sadad",
      );
    }

    async function ageOrder(orderId: string, ageMs: number) {
      const created = new Date(when.getTime() - ageMs).toISOString();
      await db.execute({
        sql: "UPDATE orders SET created_at=? WHERE id=?",
        args: [created, orderId],
      });
    }

    test("payment after the order was cancelled records late_paid and does not tell customer it failed", async () => {
      const order = await placeSadad();
      await ageOrder(order.id, SADAD_PAYMENT_EXPIRY_MS + 60_000);
      const at = when.toISOString();
      await db.execute({
        sql: "UPDATE orders SET status='cancelled', closed_at=?, updated_at=? WHERE id=?",
        args: [at, at, order.id],
      });

      const lateFact: VerifiedPaymentFact = {
        orderId: order.id,
        provider: "sadad",
        reference: `SD-late-${order.id}`,
        amountMinor: order.totalMinor,
        outcome: "paid",
        eventKind: "webhook",
        ourStatus: "paid",
      };
      const webhookResult = await payments.applyVerifiedFact(lateFact, when);
      assert.equal("latePaid" in webhookResult && webhookResult.latePaid, true);
      assert.equal(callbackReturnKind("paid", webhookResult), "received");

      const attention = (
        await db.execute({
          sql: "SELECT payment_attention, paid_at, status FROM orders WHERE id=?",
          args: [order.id],
        })
      ).rows[0];
      assert.equal(String(attention.payment_attention), "late_paid");
      assert.equal(attention.paid_at, null);
      assert.equal(String(attention.status), "cancelled");
      const lateEvents = (
        await db.execute({
          sql: "SELECT COUNT(*) AS n FROM payment_events WHERE order_id=? AND kind='late_paid'",
          args: [order.id],
        })
      ).rows[0];
      assert.equal(Number(lateEvents.n), 1);

      const callbackFact: VerifiedPaymentFact = {
        ...lateFact,
        eventKind: "callback",
        reference: `SD-late-cb-${order.id}`,
      };
      const callbackResult = await payments.applyVerifiedFact(
        callbackFact,
        when,
      );
      assert.equal(
        "latePaid" in callbackResult && callbackResult.latePaid,
        true,
      );
      const settled = (
        await db.execute({
          sql: "SELECT COUNT(*) AS n FROM payment_events WHERE order_id=? AND kind='settled'",
          args: [order.id],
        })
      ).rows[0];
      assert.equal(Number(settled.n), 0);
    });

    test("paid fact on voided placed order flags voided_paid with audit and ledger", async () => {
      const order = await placeSadad();
      const at = when.toISOString();
      await db.execute({
        sql: "UPDATE orders SET voided_at=?, void_reason=?, closed_at=? WHERE id=?",
        args: [at, "test_void", at, order.id],
      });
      const result = await payments.applyVerifiedFact(
        {
          orderId: order.id,
          provider: "sadad",
          reference: `SD-void-${order.id}`,
          amountMinor: order.totalMinor,
          outcome: "paid",
          eventKind: "webhook",
          ourStatus: "paid",
        },
        when,
      );
      assert.equal("latePaid" in result && result.latePaid, true);
      const row = (
        await db.execute({
          sql: "SELECT payment_attention, paid_at, status FROM orders WHERE id=?",
          args: [order.id],
        })
      ).rows[0];
      assert.equal(String(row.payment_attention), "voided_paid");
      assert.equal(row.paid_at, null);
      assert.equal(String(row.status), "placed");
      const events = (
        await db.execute({
          sql: "SELECT COUNT(*) AS n FROM payment_events WHERE order_id=? AND kind IN ('late_paid','voided_paid')",
          args: [order.id],
        })
      ).rows[0];
      assert.ok(Number(events.n) >= 1);
      const audit = (
        await db.execute({
          sql: "SELECT COUNT(*) AS n FROM audit WHERE entity_id=? AND action LIKE 'payment.%'",
          args: [order.id],
        })
      ).rows[0];
      assert.ok(Number(audit.n) >= 1);
    });

    test("amount mismatch is not settled and is flagged", async () => {
      const order = await placeSadad();
      const result = await payments.applyVerifiedFact(
        {
          orderId: order.id,
          provider: "sadad",
          reference: `SD-mismatch-${order.id}`,
          amountMinor: order.totalMinor + 100,
          outcome: "paid",
          eventKind: "webhook",
          ourStatus: "paid",
        },
        when,
      );
      assert.deepEqual(result, { applied: false, reason: "AMOUNT_MISMATCH" });
      const row = (
        await db.execute({
          sql: "SELECT status, paid_at, payment_attention FROM orders WHERE id=?",
          args: [order.id],
        })
      ).rows[0];
      assert.equal(String(row.status), "placed");
      assert.equal(row.paid_at, null);
      assert.equal(String(row.payment_attention), "amount_mismatch");
    });

    test("out-of-order webhook paid then callback failed ends paid; failed then paid ends paid", async () => {
      const a = await placeSadad();
      const paid: VerifiedPaymentFact = {
        orderId: a.id,
        provider: "sadad",
        reference: `SD-oo-a-${a.id}`,
        amountMinor: a.totalMinor,
        outcome: "paid",
        eventKind: "webhook",
        ourStatus: "paid",
      };
      await payments.applyVerifiedFact(paid, when);
      await payments.applyVerifiedFact(
        {
          ...paid,
          eventKind: "callback",
          outcome: "failed",
          ourStatus: "failed",
          reference: `SD-oo-a-fail-${a.id}`,
        },
        when,
      );
      assert.equal(
        String(
          (
            await db.execute({
              sql: "SELECT status FROM orders WHERE id=?",
              args: [a.id],
            })
          ).rows[0].status,
        ),
        "paid",
      );

      const b = await placeSadad();
      await payments.applyVerifiedFact(
        {
          orderId: b.id,
          provider: "sadad",
          reference: `SD-oo-b-fail-${b.id}`,
          amountMinor: b.totalMinor,
          outcome: "failed",
          eventKind: "callback",
          ourStatus: "failed",
        },
        when,
      );
      await payments.applyVerifiedFact(
        {
          orderId: b.id,
          provider: "sadad",
          reference: `SD-oo-b-${b.id}`,
          amountMinor: b.totalMinor,
          outcome: "paid",
          eventKind: "webhook",
          ourStatus: "paid",
        },
        when,
      );
      assert.equal(
        String(
          (
            await db.execute({
              sql: "SELECT status FROM orders WHERE id=?",
              args: [b.id],
            })
          ).rows[0].status,
        ),
        "paid",
      );
    });

    test("unsigned webhook rejected", () => {
      assert.throws(() =>
        verifySadadWebhook(
          {
            websiteRefNo: "SU-x",
            txnAmount: "5.00",
            transactionStatus: "3",
            checksumhash: "deadbeef",
          },
          sadadConfig,
        ),
      );
    });

    test("status-3 webhook with invoiceNumber accepts when signature covers it", () => {
      const body: Record<string, string> = {
        websiteRefNo: "SU-invoice-1",
        txnAmount: "12.00",
        transactionStatus: "3",
        transactionNumber: "SD-inv-1",
        invoiceNumber: "INV-EXTRA-1",
        isTestMode: "1",
      };
      body.checksumhash = sadadSignature(secret, body);
      const fact = verifySadadWebhook(body, sadadConfig);
      assert.equal(fact.outcome, "paid");
      assert.equal(fact.orderId, "SU-invoice-1");
      assert.equal(fact.reference, "SD-inv-1");
      // Dropping invoiceNumber while keeping the old checksum must fail (field is signed).
      const stale = { ...body };
      delete stale.invoiceNumber;
      assert.throws(() => verifySadadWebhook(stale, sadadConfig));
    });

    test("stuck Sadad alert counts placed unpaid orders older than 60 minutes only", async () => {
      const baseline = await ledger.countStuckSadadOrders(when);
      const fresh = await placeSadad();
      await ageOrder(fresh.id, SADAD_STUCK_ALERT_AGE_MS - 60_000);
      assert.equal(await ledger.countStuckSadadOrders(when), baseline);
      const stuck = await placeSadad();
      await ageOrder(stuck.id, SADAD_STUCK_ALERT_AGE_MS + 60_000);
      assert.equal(await ledger.countStuckSadadOrders(when), baseline + 1);
      await payments.applyVerifiedFact(
        {
          orderId: stuck.id,
          provider: "sadad",
          reference: `SD-stuck-${stuck.id}`,
          amountMinor: stuck.totalMinor,
          outcome: "paid",
          eventKind: "webhook",
          ourStatus: "paid",
        },
        when,
      );
      assert.equal(await ledger.countStuckSadadOrders(when), baseline);
    });
  },
);
