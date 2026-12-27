import { randomUUID } from "node:crypto";
import type { SqlStatement } from "@/cms/sql";
import { db } from "@/cms/db";
import { assertRuntimeIdentity } from "@/cms/env-guard";
import { auditInsert } from "@/cms/audit";
import { initOrders } from "./checkout/repository";
import { afterChange } from "./write";
import { appendPaymentEvent, updateAttemptStatus } from "./ledger";
import { redeemHeldCouponStatements } from "./coupons/repository";
import {
  markAttemptPaidForProviderStatement,
  markAttemptPaidStatement,
} from "./payment-attempt";
import type { VerifiedPaymentFact } from "./payment-gateway/types";
import type { PaymentModeMismatchError } from "./payment-gateway/errors";
import { NOT_VOIDED } from "./visibility";
import { paymentLog } from "./payment-log";

export type ProviderEvent = {
  provider: string;
  reference: string;
  type: string;
};

/** A provider only describes the payment result. It does not write the order. */
export interface PaymentProvider {
  readonly name: string;
  eventFor(orderId: string): ProviderEvent;
}

export const mockProvider: PaymentProvider = {
  name: "mock",
  eventFor(orderId) {
    return {
      provider: "mock",
      reference: `mock:${orderId}`,
      type: "mock.paid",
    };
  },
};

export const sadadProvider: PaymentProvider = {
  name: "sadad",
  eventFor(orderId) {
    return {
      provider: "sadad",
      reference: `sadad:${orderId}`,
      type: "sadad.paid",
    };
  },
};

export type SettlementGate = {
  method: string;
  /** Customer mock-pay requires session. Webhook/callback omit it after crypto verify. */
  sessionHash?: string;
};

/**
 * The only write path that settles a payment.
 * It sets status and paid_at. It does not change created_at, totals, lines, or customer fields.
 */
export async function settlePayment(
  orderId: string,
  event: ProviderEvent,
  gate: SettlementGate,
  now = new Date(),
) {
  await initOrders();
  const at = now.toISOString();
  const sessionClause = gate.sessionHash ? "AND session_hash=?" : "";
  const args = gate.sessionHash
    ? [at, at, orderId, gate.sessionHash, gate.method]
    : [at, at, orderId, gate.method];
  const result = await db.batch(
    [
      {
        sql: `UPDATE orders SET status='paid', paid_at=?, updated_at=?
        WHERE id=? ${sessionClause} AND payment_method=? AND status='placed' AND paid_at IS NULL AND ${NOT_VOIDED}`,
        args,
      },
      afterChange(
        auditInsert(
          { actor: `${event.provider}-gateway`, ip: null, userAgent: null },
          {
            action: "order.status",
            entityType: "order",
            entityId: orderId,
            diff: { status: { from: "placed", to: "paid" } },
          },
        ),
      ),
      {
        sql: "INSERT OR IGNORE INTO order_outbox (id,order_id,event,created_at) SELECT ?,?,'order.paid',? WHERE changes()=1",
        args: [randomUUID(), orderId, at],
      },
      {
        sql: "INSERT OR IGNORE INTO order_events (id,order_id,provider_event,type,created_at) SELECT ?,?,?,?,? WHERE changes()=1",
        args: [randomUUID(), orderId, event.reference, event.type, at],
      },
      markAttemptPaidForProviderStatement(
        orderId,
        event.provider,
        at,
        event.reference,
      ),
      ...redeemHeldCouponStatements(orderId, at),
    ],
    "write",
  );
  return result[0].rowsAffected === 1;
}

async function flagPaidAttention(
  fact: VerifiedPaymentFact,
  orderNumber: number | null,
  now: Date,
  attention: "late_paid" | "voided_paid",
) {
  const at = now.toISOString();
  const kind = attention;
  await appendPaymentEvent(
    {
      orderId: fact.orderId,
      provider: fact.provider,
      kind,
      ourStatus: "paid",
      providerReference: fact.reference,
      amountMinor: fact.amountMinor,
      eventKey: `${attention}:${fact.reference}`,
    },
    now,
  );
  await db.batch(
    [
      {
        sql: `UPDATE orders SET payment_attention=?, updated_at=?
        WHERE id=? AND paid_at IS NULL AND (payment_attention IS NULL OR payment_attention!=?)`,
        args: [attention, at, fact.orderId, attention],
      },
      afterChange(
        auditInsert(
          { actor: `${fact.provider}-gateway`, ip: null, userAgent: null },
          {
            action: `payment.${attention}`,
            entityType: "order",
            entityId: fact.orderId,
            label: "manual_refund",
            diff: {
              paymentAttention: { from: null, to: attention },
              reference: fact.reference,
            },
          },
        ),
      ),
    ],
    "write",
  );
  paymentLog("error", {
    event: `payment.${attention}`,
    orderId: fact.orderId,
    orderNumber: orderNumber ?? undefined,
    provider: fact.provider,
    outcome: "paid",
    amountMinor: fact.amountMinor,
    reason:
      attention === "voided_paid"
        ? "paid_on_voided_order"
        : "paid_after_cancel_or_non_placed",
  });
}

/** Apply a verified vendor fact: ledger first, settle only when paid + amount matches. */
export async function applyVerifiedFact(
  fact: VerifiedPaymentFact,
  now = new Date(),
) {
  await assertRuntimeIdentity();
  await initOrders();
  const order = (
    await db.execute({
      sql: "SELECT id, total_minor, payment_method, paid_at, status, order_number, voided_at FROM orders WHERE id=?",
      args: [fact.orderId],
    })
  ).rows[0];
  if (!order) return { applied: false as const, reason: "NOT_FOUND" as const };
  const orderNumber =
    order.order_number == null ? null : Number(order.order_number);
  if (Number(order.total_minor) !== fact.amountMinor) {
    await appendPaymentEvent(
      {
        orderId: fact.orderId,
        provider: fact.provider,
        kind: fact.eventKind,
        ourStatus: "failed",
        providerReference: fact.reference,
        amountMinor: fact.amountMinor,
        eventKey: `${fact.eventKind}:amount-mismatch:${fact.reference}`,
      },
      now,
    );
    if (fact.outcome === "paid") {
      await db.execute({
        sql: `UPDATE orders SET payment_attention=COALESCE(payment_attention, 'amount_mismatch'), updated_at=?
          WHERE id=? AND paid_at IS NULL`,
        args: [now.toISOString(), fact.orderId],
      });
    }
    return { applied: false as const, reason: "AMOUNT_MISMATCH" as const };
  }

  await appendPaymentEvent(
    {
      orderId: fact.orderId,
      provider: fact.provider,
      kind: fact.eventKind,
      ourStatus: fact.ourStatus,
      providerReference: fact.reference,
      amountMinor: fact.amountMinor,
      eventKey: `${fact.eventKind}:${fact.reference}`,
    },
    now,
  );

  if (fact.outcome !== "paid") {
    await updateAttemptStatus(
      fact.orderId,
      fact.provider,
      fact.ourStatus,
      fact.reference,
      now,
    );
    return { applied: true as const, settled: false as const };
  }

  if (order.paid_at)
    return {
      applied: true as const,
      settled: false as const,
      alreadyPaid: true as const,
    };

  if (order.voided_at) {
    await flagPaidAttention(fact, orderNumber, now, "voided_paid");
    return {
      applied: true as const,
      settled: false as const,
      latePaid: true as const,
    };
  }

  const status = String(order.status);
  if (status !== "placed") {
    await flagPaidAttention(fact, orderNumber, now, "late_paid");
    return {
      applied: true as const,
      settled: false as const,
      latePaid: true as const,
    };
  }

  const method = String(order.payment_method);
  const settled = await settlePayment(
    fact.orderId,
    {
      provider: fact.provider,
      reference: fact.reference,
      type: `${fact.provider}.paid`,
    },
    { method },
    now,
  );
  if (settled) {
    await appendPaymentEvent(
      {
        orderId: fact.orderId,
        provider: fact.provider,
        kind: "settled",
        ourStatus: "paid",
        providerReference: fact.reference,
        amountMinor: fact.amountMinor,
        eventKey: `settled:${fact.reference}`,
      },
      now,
    );
  } else {
    // Race: another writer cancelled/voided between our read and settle.
    const latest = (
      await db.execute({
        sql: "SELECT status, paid_at, voided_at FROM orders WHERE id=?",
        args: [fact.orderId],
      })
    ).rows[0];
    if (latest && !latest.paid_at && latest.voided_at) {
      await flagPaidAttention(fact, orderNumber, now, "voided_paid");
      return {
        applied: true as const,
        settled: false as const,
        latePaid: true as const,
      };
    }
    if (latest && !latest.paid_at && String(latest.status) !== "placed") {
      await flagPaidAttention(fact, orderNumber, now, "late_paid");
      return {
        applied: true as const,
        settled: false as const,
        latePaid: true as const,
      };
    }
  }
  return { applied: true as const, settled };
}

/** Record a signed-mode-flag mismatch without settling the order. */
export async function recordPaymentModeMismatch(
  details: PaymentModeMismatchError["details"],
  now = new Date(),
) {
  await assertRuntimeIdentity();
  await initOrders();
  const order = (
    await db.execute({
      sql: "SELECT id FROM orders WHERE id=?",
      args: [details.orderId],
    })
  ).rows[0];
  if (!order) return { recorded: false as const };
  const at = now.toISOString();
  await appendPaymentEvent(
    {
      orderId: details.orderId,
      provider: details.provider,
      kind: details.attention,
      ourStatus: "failed",
      providerReference: details.reference,
      amountMinor: details.amountMinor,
      eventKey: `${details.attention}:${details.eventKind}:${details.reference}`,
    },
    now,
  );
  await db.batch(
    [
      {
        sql: `UPDATE orders SET payment_attention=?, updated_at=? WHERE id=? AND paid_at IS NULL`,
        args: [details.attention, at, details.orderId],
      },
      afterChange(
        auditInsert(
          { actor: `${details.provider}-gateway`, ip: null, userAgent: null },
          {
            action: details.event,
            entityType: "order",
            entityId: details.orderId,
            label: details.attention,
            diff: {
              paymentAttention: { from: null, to: details.attention },
              reason: details.reason,
              reference: details.reference,
            },
          },
        ),
      ),
    ],
    "write",
  );
  return { recorded: true as const };
}

/** Statements for a pay-at-pickup collection. The caller runs them in the status batch, after changes()=1. */
export function counterSettlementStatements(
  orderId: string,
  at: string,
): SqlStatement[] {
  return [
    {
      sql: `UPDATE orders SET paid_at=COALESCE(paid_at, ?) WHERE id=? AND payment_method='pay_at_pickup' AND changes()=1`,
      args: [at, orderId],
    },
    {
      sql: "INSERT OR IGNORE INTO order_outbox (id,order_id,event,created_at) SELECT ?,?,'order.paid',? WHERE changes()=1",
      args: [randomUUID(), orderId, at],
    },
    {
      sql: "INSERT OR IGNORE INTO order_events (id,order_id,provider_event,type,created_at) SELECT ?,?,?,?,? WHERE changes()=1",
      args: [randomUUID(), orderId, `counter:${orderId}`, "counter.paid", at],
    },
    markAttemptPaidStatement(orderId, at),
    ...redeemHeldCouponStatements(orderId, at),
  ];
}
