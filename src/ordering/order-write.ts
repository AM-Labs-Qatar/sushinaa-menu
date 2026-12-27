import { db } from "@/cms/db";
import type { DbRow, SqlStatement } from "@/cms/sql";
import { CheckoutError } from "@/ordering/checkout/validation";
import {
  composeOrderNumber,
  ORDER_NUMBER_FLOOR,
  orderSequence,
  qatarDay,
} from "@/ordering/order-number";

type Queryable = {
  execute(statement: SqlStatement): Promise<{ rows: DbRow[] }>;
};

/**
 * Open the write transaction that creates an order. SQLite answers SQLITE_BUSY
 * while another writer holds the lock, so wait and retry (up to 20 times).
 */
export async function beginOrderWrite() {
  for (let n = 0; ; n++) {
    try {
      return await db.transaction("write");
    } catch (error) {
      if (
        n >= 20 ||
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "SQLITE_BUSY"
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 * (n + 1)));
    }
  }
}

/**
 * Next branch-day order number, read inside the caller's write transaction so two
 * orders cannot take the same sequence. Throws LIMIT after 999 orders in a Qatar day.
 */
export async function nextOrderNumber(
  tx: Queryable,
  branchId: string,
  now: string,
) {
  const day = qatarDay(new Date(now));
  const latest = (
    await tx.execute({
      sql: "SELECT order_number FROM orders WHERE branch_id=? AND created_at>=? AND created_at<? AND order_number>=? ORDER BY order_number DESC LIMIT 1",
      args: [
        branchId,
        day.start.toISOString(),
        day.end.toISOString(),
        ORDER_NUMBER_FLOOR,
      ],
    })
  ).rows[0];
  const sequence = latest ? orderSequence(Number(latest.order_number)) + 1 : 1;
  if (sequence > 999) throw new CheckoutError("LIMIT");
  return composeOrderNumber(branchId, day.month, day.day, sequence);
}
