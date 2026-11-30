import { initDb, db, databaseUrl } from "@/cms/db";
import { orderDatabaseAllowed, OrderingUnavailable } from "@/ordering/guard";
import type { BranchId } from "@/branches/branches";
import type { OrderSnapshot } from "@/ordering/checkout/quote";
import { ORDER_SURFACE_POS_SQL } from "@/ordering/surface";
import { toOxiposOrder, type OxiposOrder, type PosExportSource } from "./map-order";

/**
 * Assign export ids only to live (non-cancelled) restaurant tickets.
 * Cancelled-after-export rows keep an existing pos_export_id and reappear in the pull feed.
 */
const POS_EXPORT_ASSIGN = `status NOT IN ('cancelled') AND ${ORDER_SURFACE_POS_SQL}`;

/** Pending pull: unaccepted restaurant rows with an export id, including cancelled-after-export. */
const POS_PENDING = `pos_export_id IS NOT NULL AND accepted_by_pos_at IS NULL AND ${ORDER_SURFACE_POS_SQL}`;

async function requireOrderDb() {
  if (!orderDatabaseAllowed(databaseUrl)) throw new OrderingUnavailable();
  await initDb();
}

function sourceFromRow(row: Record<string, unknown>): (PosExportSource & { cancelled: boolean }) | null {
  const posExportId = Number(row.pos_export_id);
  if (!Number.isInteger(posExportId) || posExportId < 1) return null;
  let snapshot: OrderSnapshot & { branchName?: string };
  try {
    snapshot = JSON.parse(String(row.snapshot)) as OrderSnapshot & {
      branchName?: string;
    };
  } catch {
    return null;
  }
  if (!Array.isArray(snapshot.lines) || !snapshot.lines.length) return null;
  return {
    posExportId,
    branchName: snapshot.branchName || String(row.branch_id || ""),
    customerName: String(row.customer_name || snapshot.customer?.name || ""),
    customerPhone: String(row.customer_phone || snapshot.customer?.phone || ""),
    instructions: String(row.instructions || snapshot.customer?.instructions || ""),
    lines: snapshot.lines,
    cancelled: String(row.status) === "cancelled",
  };
}

/** Assign integer export ids once, outside checkout concurrency. */
async function ensurePosExportIds(branchId: BranchId) {
  const missing = await db.execute({
    sql: `SELECT id FROM orders
      WHERE branch_id=? AND accepted_by_pos_at IS NULL AND pos_export_id IS NULL
        AND ${POS_EXPORT_ASSIGN}
      ORDER BY created_at ASC, id ASC
      LIMIT 100`,
    args: [branchId],
  });
  for (const row of missing.rows) {
    await db.execute({
      sql: `UPDATE orders
        SET pos_export_id = (SELECT COALESCE(MAX(pos_export_id), 0) + 1 FROM orders)
        WHERE id=? AND pos_export_id IS NULL`,
      args: [String(row.id)],
    });
  }
}

/** Placed or cancelled-after-export, not yet accepted by POS, for one branch. */
export async function listPendingOxiposOrders(
  branchId: BranchId,
): Promise<OxiposOrder[]> {
  await requireOrderDb();
  await ensurePosExportIds(branchId);
  const result = await db.execute({
    sql: `SELECT pos_export_id, branch_id, snapshot, customer_name, customer_phone, instructions, status
       FROM orders
      WHERE branch_id=? AND ${POS_PENDING}
      ORDER BY pos_export_id ASC
      LIMIT 100`,
    args: [branchId],
  });
  const out: OxiposOrder[] = [];
  for (const row of result.rows) {
    const source = sourceFromRow(row as Record<string, unknown>);
    if (!source) continue;
    if (!source.customerName || !source.customerPhone) continue;
    out.push(toOxiposOrder(source));
  }
  return out;
}

/** Parse POS export id from the path segment. Rejects scientific / hex / padded forms. */
export function parsePosExportId(raw: string): number | null {
  if (!/^[1-9]\d{0,15}$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Marks an order accepted by POS (including cancelled-after-export acks).
 * Scoped to the shop's branch. Idempotent when already accepted.
 */
export async function acceptOxiposOrder(
  posExportId: number,
  branchId: BranchId,
): Promise<"ok" | "missing"> {
  await requireOrderDb();
  if (!Number.isInteger(posExportId) || posExportId < 1) return "missing";
  const now = new Date().toISOString();
  const result = await db.execute({
    sql: `UPDATE orders SET accepted_by_pos_at=COALESCE(accepted_by_pos_at, ?), updated_at=?
            WHERE pos_export_id=? AND branch_id=? AND ${ORDER_SURFACE_POS_SQL}`,
    args: [now, now, posExportId, branchId],
  });
  return result.rowsAffected === 1 ? "ok" : "missing";
}

/**
 * Side-effects after an order row is already `cancelled`.
 * Safe no-ops when the row is not a restaurant export. Callable inside an open tx.
 */
export function oxiposCancellationStatements(
  orderId: string,
  at: string,
): { sql: string; args: (string | number)[] }[] {
  return [
    {
      sql: `UPDATE orders SET accepted_by_pos_at=NULL, updated_at=?
        WHERE id=? AND status='cancelled' AND pos_export_id IS NOT NULL AND ${ORDER_SURFACE_POS_SQL}`,
      args: [at, orderId],
    },
    {
      sql: `INSERT OR IGNORE INTO order_outbox (id, order_id, event, created_at)
        SELECT ?, ?, 'order.cancelled', ? WHERE changes()=1`,
      args: [orderId, orderId, at],
    },
  ];
}

/**
 * After a restaurant-surface order with an export id is cancelled: clear POS accept
 * so it reappears in the pull feed, and write an idempotent outbox cancel event
 * (order id is the outbox row id). Call from every cancel path — not only CMS.
 */
export async function recordOxiposCancellation(
  orderId: string,
  now = new Date(),
): Promise<void> {
  await requireOrderDb();
  await db.batch(oxiposCancellationStatements(orderId, now.toISOString()), "write");
}
