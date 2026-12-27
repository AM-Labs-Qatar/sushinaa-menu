import { randomUUID } from "node:crypto";
import { db } from "@/cms/db";
import type { DbRow, SqlStatement } from "@/cms/sql";
import { markAttemptPaidStatement } from "./payment-attempt";
import { redeemHeldCouponStatements } from "./coupons/repository";
import {
  COUNTER_PENDING,
  isStoredTenderKind,
  paymentMethodFromTenders,
  type TenderLine,
} from "./counter-tender";

/**
 * Statements to settle a staff counter order with tender lines.
 * Caller runs them in the status batch after changes()=1 on the status UPDATE.
 * Server-only — do not import from client components.
 */
export function counterTenderSettlementStatements(
  orderId: string,
  at: string,
  tenders: TenderLine[],
): SqlStatement[] {
  const method = paymentMethodFromTenders(tenders);
  return [
    {
      sql: `UPDATE orders SET paid_at=COALESCE(paid_at, ?), payment_method=? WHERE id=? AND payment_method=? AND changes()=1`,
      args: [at, method, orderId, COUNTER_PENDING],
    },
    ...storedTenderInserts(orderId, at, tenders, true),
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

type Executor = {
  execute(statement: SqlStatement): Promise<{ rows: DbRow[] }>;
};

/**
 * Stored tender lines of an order, in tender order. Cash and card only:
 * `sadad_app` lives on `orders.payment_method` (see effectiveOrderTenders).
 */
export async function orderTenders(
  orderId: string,
  executor: Executor = db,
): Promise<TenderLine[]> {
  return (
    await executor.execute({
      sql: "SELECT kind, amount_minor, card_last4 FROM order_tenders WHERE order_id=? ORDER BY position, created_at, id",
      args: [orderId],
    })
  ).rows.map((row) => ({
    kind: String(row.kind) as TenderLine["kind"],
    amountMinor: Number(row.amount_minor),
    ...(typeof row.card_last4 === "string" && row.card_last4
      ? { cardLast4: row.card_last4 }
      : {}),
  }));
}

/**
 * One owner for the order_tenders insert: one row per stored (cash or card)
 * line, keeping the line's position in the split. `afterPrevious` chains each
 * insert on changes()=1 of the statement before it in the batch.
 */
export function storedTenderInserts(
  orderId: string,
  at: string,
  tenders: TenderLine[],
  afterPrevious: boolean,
): SqlStatement[] {
  return tenders
    .map((line, position) => ({ line, position }))
    .filter(({ line }) => isStoredTenderKind(line.kind))
    .map(({ line, position }) => ({
      sql: `INSERT INTO order_tenders (id, order_id, kind, amount_minor, card_last4, position, created_at)
        ${afterPrevious ? "SELECT ?,?,?,?,?,?,? WHERE changes()=1" : "VALUES (?,?,?,?,?,?,?)"}`,
      args: [
        randomUUID(),
        orderId,
        line.kind,
        line.amountMinor,
        line.cardLast4 ?? null,
        position,
        at,
      ] as (string | number | null)[],
    }));
}
