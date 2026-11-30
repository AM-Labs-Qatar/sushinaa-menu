import { randomUUID, createHash } from "node:crypto";
import { auditInsert, type AuditContext } from "@/cms/audit";
import { initOrders } from "@/ordering/checkout/repository";
import type { OrderSnapshot } from "@/ordering/checkout/quote";
import { beginOrderWrite, nextOrderNumber } from "@/ordering/order-write";
import { ORDER_SURFACE_STAFF } from "@/ordering/surface";
import { COUNTER_PENDING } from "@/ordering/counter-tender";
import { CheckoutError } from "@/ordering/checkout/validation";
import { afterChange } from "@/ordering/write";

function staffSessionHash(username: string) {
  return createHash("sha256").update(`staff:${username}`).digest("hex");
}

export type StaffPersistResult = {
  id: string;
  orderNumber: number;
  totalMinor: number;
  status: string;
  reused: boolean;
};

export async function persistStaffOrder(input: {
  snapshot: OrderSnapshot;
  revision: number;
  plate: string;
  phone: string;
  instructions: string;
  idempotencyKey: string;
  createdBy: string;
  ctx: AuditContext;
}): Promise<StaffPersistResult> {
  await initOrders();
  const sessionHash = staffSessionHash(input.createdBy);
  const requestHash = createHash("sha256")
    .update(JSON.stringify({
      branchId: input.snapshot.branchId,
      plate: input.plate,
      phone: input.phone,
      instructions: input.instructions,
      lines: input.snapshot.lines,
      totalMinor: input.snapshot.totalMinor,
    }))
    .digest("hex");

  const tx = await beginOrderWrite();
  try {
    // UNIQUE(session_hash, idempotency_key) — request_hash already binds branch/body.
    const previous = (await tx.execute({
      sql: "SELECT id, order_number, total_minor, status, request_hash FROM orders WHERE session_hash=? AND idempotency_key=?",
      args: [sessionHash, input.idempotencyKey],
    })).rows[0];
    if (previous) {
      if (String(previous.request_hash) !== requestHash) throw new CheckoutError("CONFLICT");
      // Same key + same body: return the original ticket even after kitchen progress
      // (lost-response retry must not CONFLICT once the punch already landed).
      await tx.commit();
      return {
        id: String(previous.id),
        orderNumber: Number(previous.order_number),
        totalMinor: Number(previous.total_minor),
        status: String(previous.status),
        reused: true,
      };
    }

    const id = `SU-${randomUUID()}`;
    const now = new Date().toISOString();
    const orderNumber = await nextOrderNumber(tx, input.snapshot.branchId, now);

    const payload = JSON.stringify({
      version: 2,
      menuRevision: input.revision,
      ...input.snapshot,
      customer: {
        ...input.snapshot.customer,
        plate: input.plate,
        instructions: input.instructions,
      },
    });

    await tx.batch([
      {
        sql: `INSERT INTO orders (
          id, session_hash, idempotency_key, request_hash, snapshot, branch_id, order_number,
          total_minor, currency, customer_name, customer_phone, car_plate, car_colour, car_model,
          instructions, created_at, updated_at, payment_method, order_surface, status, created_by
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        args: [
          id, sessionHash, input.idempotencyKey, requestHash, payload, input.snapshot.branchId, orderNumber,
          input.snapshot.totalMinor, input.snapshot.currency, "", input.phone, input.plate, "", "",
          input.instructions, now, now, COUNTER_PENDING, ORDER_SURFACE_STAFF, "preparing", input.createdBy,
        ],
      },
      {
        sql: "INSERT INTO order_outbox (id,order_id,event,created_at) VALUES (?,?,'order.placed',?)",
        args: [randomUUID(), id, now],
      },
      afterChange(auditInsert(input.ctx, {
        action: "order.created",
        entityType: "order",
        entityId: id,
        diff: { status: { from: null, to: "preparing" }, surface: ORDER_SURFACE_STAFF, createdBy: input.createdBy },
      })),
    ]);
    await tx.commit();
    return { id, orderNumber, totalMinor: input.snapshot.totalMinor, status: "preparing", reused: false };
  } finally {
    tx.close();
  }
}
