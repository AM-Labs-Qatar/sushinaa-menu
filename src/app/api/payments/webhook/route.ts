import {
  applyVerifiedFact,
  recordPaymentModeMismatch,
} from "@/ordering/payments";
import { PaymentModeMismatchError } from "@/ordering/payment-gateway/errors";
import { assertRuntimeIdentity } from "@/cms/env-guard";
import {
  gateway,
  resolvePaymentProvider,
  webhookAck,
} from "@/ordering/payment-gateway/resolve";
import {
  loggedModeValue,
  paymentLog,
  sadadWebhookFields,
} from "@/ordering/payment-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ack = () =>
  Response.json(webhookAck(), {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });

/**
 * Authoritative Sadad settlement for online-paid pickup orders.
 * Sadad requires HTTP 200 {"status":"success"} for every delivery, including bad
 * checksums and duplicates (non-200 triggers retries), so invalid or unverified
 * payloads are logged and acked without acting on them. No per-IP rate limit:
 * every delivery comes from Sadad's servers and only a valid signature acts.
 * Our own failures (runtime identity, DB) still return 500 so Sadad retries.
 */
export async function POST(request: Request) {
  try {
    if (resolvePaymentProvider() !== "sadad") {
      paymentLog("warn", {
        event: "webhook.skipped",
        reason: "provider_not_sadad",
      });
      return ack();
    }
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      paymentLog("error", {
        event: "webhook.verify_failed",
        reason: "INVALID_JSON",
      });
      return ack();
    }
    const fieldNames =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? Object.keys(raw as object).sort()
        : [];
    const asStrings: Record<string, string | undefined> = {};
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [key, value] of Object.entries(
        raw as Record<string, unknown>,
      )) {
        if (value != null) asStrings[key] = String(value);
      }
    }
    const gatewayNote = sadadWebhookFields(asStrings);
    const orderHint = asStrings.websiteRefNo || undefined;
    const isTestMode = loggedModeValue(asStrings.isTestMode);
    paymentLog("info", {
      event: "webhook.received",
      fieldNames,
      orderId: orderHint,
      ...gatewayNote,
      ...(isTestMode ? { isTestMode } : {}),
    });

    await assertRuntimeIdentity();
    let fact;
    try {
      fact = await gateway().verifyWebhook(raw);
    } catch (error) {
      if (error instanceof PaymentModeMismatchError) {
        await recordPaymentModeMismatch(error.details);
        return ack();
      }
      const reason = error instanceof Error ? error.message : "VERIFY_FAILED";
      // Log only: never write payment_events for unverified payloads. Those rows
      // feed failedPaymentCount and would let anyone with an order id lock the pay CTA.
      paymentLog("error", {
        event: "webhook.verify_failed",
        reason,
        orderId: orderHint || gatewayNote.websiteRefNo,
        fieldNames,
        ...gatewayNote,
        websiteRefNo: gatewayNote.websiteRefNo,
        invoiceNumber: gatewayNote.invoiceNumber,
      });
      return ack();
    }

    const result = await applyVerifiedFact(fact);
    paymentLog("info", {
      event: "webhook.applied",
      orderId: fact.orderId,
      provider: fact.provider,
      outcome: fact.outcome,
      amountMinor: fact.amountMinor,
      settled: "settled" in result ? Boolean(result.settled) : false,
      alreadyPaid:
        "alreadyPaid" in result ? Boolean(result.alreadyPaid) : undefined,
      reason: "reason" in result ? String(result.reason) : undefined,
      ...gatewayNote,
    });
    return ack();
  } catch (error) {
    paymentLog("error", {
      event: "webhook.error",
      reason: error instanceof Error ? error.message : "UNKNOWN",
    });
    return Response.json({ status: "error" }, { status: 500 });
  }
}
