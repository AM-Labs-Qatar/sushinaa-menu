import { randomUUID, createHash } from "node:crypto";
import { auditInsert, type AuditContext } from "@/cms/audit";
import { db } from "@/cms/db";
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

/**
 * One owner for the staff punch idempotency hash. It binds the pre-coupon
 * subtotal (the discount is derived from it), so a lost-response retry can be
 * recognised before the coupon is previewed: a held code must not block the
 * replay of the punch that holds it.
 */
export function staffRequestHash(input: {
  branchId: string;
  plate: string;
  phone: string;
  instructions: string;
  couponCode: string;
  lines: OrderSnapshot["lines"];
  subtotalMinor: number;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        branchId: input.branchId,
        plate: input.plate,
        phone: input.phone,
        instructions: input.instructions,
        couponCode: input.couponCode,
        lines: input.lines,
        subtotalMinor: input.subtotalMinor,
      }),
    )
    .digest("hex");
}

/**
 * Fast-path replay check before any coupon preview: the same key + same body
 * returns the original ticket. The in-transaction check in persistStaffOrder
 * stays the atomic guard; this read only lets a coupon replay through.
 */
export async function findStaffReplay(input: {
  createdBy: string;
  idempotencyKey: string;
  requestHash: string;
}): Promise<StaffPersistResult | null> {
  await initOrders();
  const sessionHash = staffSessionHash(input.createdBy);
  const previous = (
    await db.execute({
      sql: "SELECT id, order_number, total_minor, status, request_hash FROM orders WHERE session_hash=? AND idempotency_key=?",
      args: [sessionHash, input.idempotencyKey],
    })
  ).rows[0];
  if (!previous) return null;
  if (String(previous.request_hash) !== input.requestHash)
    throw new CheckoutError("CONFLICT");
  return {
    id: String(previous.id),
    orderNumber: Number(previous.order_number),
    totalMinor: Number(previous.total_minor),
    status: String(previous.status),
    reused: true,
  };
}

export async function persistStaffOrder(input: {
  snapshot: OrderSnapshot;
  revision: number;
  plate: string;
  phone: string;
  instructions: string;
  couponCode?: string;
  subtotalMinor: number;
  idempotencyKey: string;
  createdBy: string;
  ctx: AuditContext;
}): Promise<StaffPersistResult> {
  await initOrders();
  const sessionHash = staffSessionHash(input.createdBy);
  const requestHash = staffRequestHash({
    branchId: input.snapshot.branchId,
    plate: input.plate,
    phone: input.phone,
    instructions: input.instructions,
    couponCode: input.couponCode ?? "",
    lines: input.snapshot.lines,
    subtotalMinor: input.subtotalMinor,
  });

  const tx = await beginOrderWrite();
  try {
    // UNIQUE(session_hash, idempotency_key) — request_hash already binds branch/body.
    const previous = (
      await tx.execute({
        sql: "SELECT id, order_number, total_minor, status, request_hash FROM orders WHERE session_hash=? AND idempotency_key=?",
        args: [sessionHash, input.idempotencyKey],
      })
    ).rows[0];
    if (previous) {
      if (String(previous.request_hash) !== requestHash)
        throw new CheckoutError("CONFLICT");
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
          id,
          sessionHash,
          input.idempotencyKey,
          requestHash,
          payload,
          input.snapshot.branchId,
          orderNumber,
          input.snapshot.totalMinor,
          input.snapshot.currency,
          "",
          input.phone,
          input.plate,
          "",
          "",
          input.instructions,
          now,
          now,
          COUNTER_PENDING,
          ORDER_SURFACE_STAFF,
          "preparing",
          input.createdBy,
        ],
      },
      {
        sql: "INSERT INTO order_outbox (id,order_id,event,created_at) VALUES (?,?,'order.placed',?)",
        args: [randomUUID(), id, now],
      },
      afterChange(
        auditInsert(input.ctx, {
          action: "order.created",
          entityType: "order",
          entityId: id,
          diff: {
            status: { from: null, to: "preparing" },
            surface: ORDER_SURFACE_STAFF,
            createdBy: input.createdBy,
          },
        }),
      ),
    ]);
    // Hold the coupon in the same write as the order: a failed hold rolls the
    // punch back with it (the transaction is never committed). The coupon table
    // loads only when a code is present, like the preview in createStaffOrder.
    if (input.couponCode) {
      const { claimCouponOn } = await import("@/ordering/coupons/repository");
      await claimCouponOn(tx, input.couponCode, id, {
        subtotalMinor: input.subtotalMinor,
        branchId: input.snapshot.branchId,
        channel: "pos",
        customerPhone: input.phone || null,
      });
    }
    await tx.commit();
    return {
      id,
      orderNumber,
      totalMinor: input.snapshot.totalMinor,
      status: "preparing",
      reused: false,
    };
  } finally {
    tx.close();
  }
}
