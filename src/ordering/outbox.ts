import { db } from "@/cms/db";
import { initOrders } from "@/ordering/checkout/repository";

export type OutboxEvent = {
  id: string;
  orderId: string;
  event: string;
  createdAt: string;
};

/** Undelivered outbox rows in creation order. No external worker yet — this is the read seam. */
export async function readUndeliveredOutbox(limit = 100): Promise<OutboxEvent[]> {
  await initOrders();
  const result = await db.execute({
    sql: `SELECT id, order_id, event, created_at FROM order_outbox
      WHERE delivered_at IS NULL ORDER BY created_at ASC, id ASC LIMIT ?`,
    args: [limit],
  });
  return result.rows.map((row) => ({
    id: String(row.id),
    orderId: String(row.order_id),
    event: String(row.event),
    createdAt: String(row.created_at),
  }));
}

/** Marks one outbox row delivered. Returns false when already delivered or missing. */
export async function markOutboxDelivered(id: string, at = new Date()): Promise<boolean> {
  await initOrders();
  const result = await db.execute({
    sql: `UPDATE order_outbox SET delivered_at=? WHERE id=? AND delivered_at IS NULL`,
    args: [at.toISOString(), id],
  });
  return result.rowsAffected === 1;
}
