import { randomUUID } from "node:crypto";
import { db, initDb } from "@/cms/db";
import type { DbRow, SqlStatement } from "@/cms/sql";
import { withWriteTransaction } from "@/cms/transaction";
import { validateManualCode } from "./code";
import { couponOffer } from "./discount";
import { evaluateCoupon, rejectionError } from "./evaluate";
import { sadadTxnSql } from "@/ordering/ledger";
import {
  statuses,
  type OrderStatus,
  type PaymentMethod,
} from "@/ordering/status";
import {
  CouponError,
  isCouponChannels,
  isCouponKind,
  isCouponStatus,
  isCouponUsageMode,
  type Coupon,
  type CouponEdit,
  type CouponEvaluation,
  type CouponOrder,
  type CouponRules,
  type CouponSnapshot,
  type CreateCouponInput,
} from "./types";
import {
  canCouponTransition,
  disableAvailable,
  holdAvailable,
  redeemHeld,
  releaseHeld,
} from "./lifecycle";
import { cancelOpenAttemptsStatement } from "@/ordering/payment-attempt";

const PAYMENT_METHODS = ["pay_at_pickup", "mock", "sadad"] as const;

export const HOLD_TTL_MS = 2 * 60 * 60 * 1000;

const COLUMNS =
  "id, code, kind, value, expires_at, status, held_order_id, held_at, redeemed_order_id, redeemed_at, disabled_at, created_at, updated_at, usage_mode, max_uses, uses_count, one_per_customer, min_order_minor, max_discount_minor, branch_ids_json, channels, starts_at, paused_at";
export { redeemHeld, releaseHeld, canCouponTransition } from "./lifecycle";

type Queryable = {
  execute(
    statement: SqlStatement,
  ): Promise<{ rows: DbRow[]; rowsAffected: number }>;
};

function text(row: DbRow, key: string): string {
  const value = row[key];
  if (typeof value !== "string" || !value)
    throw new CouponError("INVALID_VALUE");
  return value;
}

function nullableText(row: DbRow, key: string): string | null {
  const value = row[key];
  if (value == null) return null;
  if (typeof value !== "string") throw new CouponError("INVALID_VALUE");
  return value;
}

function integer(row: DbRow, key: string): number {
  const value = row[key];
  const number = typeof value === "bigint" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isInteger(number))
    throw new CouponError("INVALID_VALUE");
  return number;
}

function nullableInteger(row: DbRow, key: string): number | null {
  if (!(key in row) || row[key] == null) return null;
  return integer(row, key);
}

function nullableOrderStatus(row: DbRow, key: string): OrderStatus | null {
  const value = nullableText(row, key);
  if (!value) return null;
  return (statuses as readonly string[]).includes(value)
    ? (value as OrderStatus)
    : null;
}

function nullablePaymentMethod(row: DbRow, key: string): PaymentMethod | null {
  const value = nullableText(row, key);
  if (!value) return null;
  return (PAYMENT_METHODS as readonly string[]).includes(value)
    ? (value as PaymentMethod)
    : null;
}

function branchIdsFrom(raw: string | null): string[] | null {
  if (raw == null) return null;
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every((id) => typeof id === "string"))
    throw new CouponError("INVALID_VALUE");
  return parsed;
}

function couponFrom(row: DbRow): Coupon {
  const kind = text(row, "kind");
  const status = text(row, "status");
  const usageMode = text(row, "usage_mode");
  const channels = text(row, "channels");
  if (
    !isCouponKind(kind) ||
    !isCouponStatus(status) ||
    !isCouponUsageMode(usageMode) ||
    !isCouponChannels(channels)
  ) {
    throw new CouponError("INVALID_VALUE");
  }
  return {
    id: text(row, "id"),
    code: text(row, "code"),
    kind,
    value: integer(row, "value"),
    status,
    usageMode,
    maxUses: nullableInteger(row, "max_uses"),
    usesCount: integer(row, "uses_count"),
    onePerCustomer: integer(row, "one_per_customer") === 1,
    minOrderMinor: integer(row, "min_order_minor"),
    maxDiscountMinor: nullableInteger(row, "max_discount_minor"),
    branchIds: branchIdsFrom(nullableText(row, "branch_ids_json")),
    channels,
    startsAt: nullableText(row, "starts_at"),
    expiresAt: nullableText(row, "expires_at"),
    pausedAt: nullableText(row, "paused_at"),
    heldOrderId: nullableText(row, "held_order_id"),
    heldAt: nullableText(row, "held_at"),
    redeemedOrderId: nullableText(row, "redeemed_order_id"),
    redeemedAt: nullableText(row, "redeemed_at"),
    orderNumber: nullableInteger(row, "linked_order_number"),
    orderStatus: nullableOrderStatus(row, "linked_order_status"),
    orderPaymentMethod: nullablePaymentMethod(
      row,
      "linked_order_payment_method",
    ),
    orderPaidAt: nullableText(row, "linked_order_paid_at"),
    paymentReference: nullableText(row, "payment_reference"),
    discountedMinor: nullableInteger(row, "discounted_minor") ?? 0,
    attributedSalesMinor: nullableInteger(row, "attributed_sales_minor") ?? 0,
    disabledAt: nullableText(row, "disabled_at"),
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at"),
  };
}

function isoOrNull(
  raw: string | null | undefined,
  code: "EXPIRES_REQUIRED" | "INVALID_VALUE",
): string | null {
  if (raw == null) return null;
  const parsed = new Date(raw);
  if (!raw.trim() || Number.isNaN(parsed.getTime()))
    throw new CouponError(code);
  return parsed.toISOString();
}

function positiveOrNull(value: number | null | undefined): number | null {
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || value < 1)
    throw new CouponError("INVALID_VALUE");
  return value;
}

/** Checks a full rule set. Single-use codes have one use by definition, so they carry no limit. */
function checkedRules(rules: CouponRules): CouponRules {
  const minOrderMinor = rules.minOrderMinor;
  if (!Number.isSafeInteger(minOrderMinor) || minOrderMinor < 0)
    throw new CouponError("INVALID_VALUE");
  if (!isCouponUsageMode(rules.usageMode) || !isCouponChannels(rules.channels))
    throw new CouponError("INVALID_VALUE");
  const branchIds =
    rules.branchIds == null ? null : [...new Set(rules.branchIds)];
  if (
    branchIds &&
    (!branchIds.length || branchIds.some((id) => typeof id !== "string" || !id))
  )
    throw new CouponError("INVALID_VALUE");
  const startsAt = isoOrNull(rules.startsAt, "INVALID_VALUE");
  const expiresAt = isoOrNull(rules.expiresAt, "EXPIRES_REQUIRED");
  if (startsAt && expiresAt && expiresAt <= startsAt)
    throw new CouponError("INVALID_VALUE");
  const maxUses = positiveOrNull(rules.maxUses);
  if (rules.usageMode === "single" && maxUses !== null)
    throw new CouponError("INVALID_VALUE");
  return {
    usageMode: rules.usageMode,
    maxUses,
    onePerCustomer: rules.onePerCustomer === true,
    minOrderMinor,
    maxDiscountMinor: positiveOrNull(rules.maxDiscountMinor),
    branchIds,
    channels: rules.channels,
    startsAt,
    expiresAt,
  };
}

function ruleArgs(rules: CouponRules) {
  return [
    rules.usageMode,
    rules.maxUses,
    rules.onePerCustomer ? 1 : 0,
    rules.minOrderMinor,
    rules.maxDiscountMinor,
    rules.branchIds ? JSON.stringify(rules.branchIds) : null,
    rules.channels,
    rules.startsAt,
    rules.expiresAt,
  ];
}

function isUnique(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = "code" in error ? String(error.code) : "";
  return (
    /unique/i.test(code) || /unique constraint failed/i.test(error.message)
  );
}

async function readWhere(
  executor: Queryable,
  clause: string,
  args: string[],
): Promise<Coupon | null> {
  const row = (
    await executor.execute({
      sql: `SELECT ${COLUMNS} FROM coupons WHERE ${clause}`,
      args,
    })
  ).rows[0];
  return row ? couponFrom(row) : null;
}

async function expireHeldByTtl(
  executor: Queryable,
  now: Date,
  ttlMs: number,
  code?: string,
) {
  const at = now.toISOString();
  const before = new Date(now.getTime() - ttlMs).toISOString();
  const single = await executor.execute({
    sql: `UPDATE coupons SET ${releaseHeld.set}
      WHERE ${releaseHeld.from} AND held_at IS NOT NULL AND held_at<?${code ? " AND code=?" : ""}`,
    args: code ? [at, before, code] : [at, before],
  });
  const multi = await executor.execute({
    sql: `UPDATE coupon_redemptions SET state='released', updated_at=?
      WHERE state='held' AND created_at<?${code ? " AND coupon_id=(SELECT id FROM coupons WHERE code=?)" : ""}`,
    args: code ? [at, before, code] : [at, before],
  });
  return Number(single.rowsAffected) + Number(multi.rowsAffected);
}

async function customerUses(
  executor: Queryable,
  couponId: string,
  phone: string | null,
): Promise<number> {
  if (!phone) return 0;
  const row = (
    await executor.execute({
      sql: `SELECT COUNT(*) AS n FROM coupon_redemptions WHERE coupon_id=? AND customer_phone=? AND state IN ('held','redeemed')`,
      args: [couponId, phone],
    })
  ).rows[0];
  return Number(row?.n ?? 0);
}

function requireValid(coupon: Coupon | null, evaluation: CouponEvaluation) {
  if (evaluation.kind !== "valid") throw rejectionError(evaluation);
  if (!coupon) throw new CouponError("NOT_FOUND");
  return {
    coupon,
    discountMinor: evaluation.discountMinor,
    totalMinor: evaluation.totalMinor,
  };
}

async function evaluateByCode(
  executor: Queryable,
  code: string,
  order: CouponOrder,
  now: Date,
) {
  const normalized = validateManualCode(code);
  await expireHeldByTtl(executor, now, HOLD_TTL_MS, normalized);
  const coupon = await readWhere(executor, "code=?", [normalized]);
  const uses = coupon
    ? await customerUses(executor, coupon.id, order.customerPhone)
    : 0;
  return {
    coupon,
    evaluation: evaluateCoupon(coupon, { ...order, now, customerUses: uses }),
  };
}

export async function createCoupon(
  input: CreateCouponInput,
  now = new Date(),
): Promise<Coupon> {
  await initDb();
  const code = validateManualCode(input.code);
  const offer = couponOffer(input);
  const rules = checkedRules({
    usageMode: input.usageMode ?? "single",
    maxUses: input.maxUses ?? null,
    onePerCustomer: input.onePerCustomer ?? false,
    minOrderMinor: input.minOrderMinor ?? 0,
    maxDiscountMinor: offer.maxDiscountMinor ?? null,
    branchIds: input.branchIds ?? null,
    channels: input.channels ?? "all",
    startsAt: input.startsAt ?? null,
    expiresAt: input.expiresAt,
  });
  if (!rules.expiresAt) throw new CouponError("EXPIRES_REQUIRED");
  const at = now.toISOString();
  const id = randomUUID();
  try {
    await db.execute({
      sql: `INSERT INTO coupons (
        id, code, kind, value, status, created_at, updated_at,
        usage_mode, max_uses, one_per_customer, min_order_minor, max_discount_minor, branch_ids_json, channels, starts_at, expires_at
      ) VALUES (?, ?, ?, ?, 'available', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [id, code, offer.kind, offer.value, at, at, ...ruleArgs(rules)],
    });
  } catch (error) {
    if (isUnique(error)) throw new CouponError("CONFLICT");
    throw error;
  }
  const row = await readWhere(db, "id=?", [id]);
  if (!row) throw new CouponError("NOT_FOUND");
  return row;
}

/** Rule edits that leave kind, value, code and past redemptions as they were. */
export async function editCoupon(
  id: string,
  edit: CouponEdit,
  now = new Date(),
): Promise<Coupon> {
  await initDb();
  return withWriteTransaction(async (tx) => {
    const current = await readWhere(tx, "id=?", [id]);
    if (!current) throw new CouponError("NOT_FOUND");
    if (current.status === "disabled") throw new CouponError("CONFLICT");
    const rules = checkedRules({ ...current, ...edit });
    if (rules.maxDiscountMinor !== null && current.kind !== "percent")
      throw new CouponError("INVALID_VALUE");
    if (!rules.expiresAt) throw new CouponError("EXPIRES_REQUIRED");
    const updated = (
      await tx.execute({
        sql: `UPDATE coupons SET usage_mode=?, max_uses=?, one_per_customer=?, min_order_minor=?, max_discount_minor=?,
        branch_ids_json=?, channels=?, starts_at=?, expires_at=?, updated_at=?
        WHERE id=? RETURNING ${COLUMNS}`,
        args: [...ruleArgs(rules), now.toISOString(), id],
      })
    ).rows[0];
    if (!updated) throw new CouponError("NOT_FOUND");
    return couponFrom(updated);
  });
}

export async function setCouponPaused(
  id: string,
  paused: boolean,
  now = new Date(),
): Promise<Coupon> {
  await initDb();
  const at = now.toISOString();
  const updated = (
    await db.execute({
      sql: `UPDATE coupons SET paused_at=${paused ? "COALESCE(paused_at, ?)" : "NULL"}, updated_at=?
      WHERE id=? AND status<>'disabled' RETURNING ${COLUMNS}`,
      args: paused ? [at, at, id] : [at, id],
    })
  ).rows[0];
  if (updated) return couponFrom(updated);
  if (!(await readWhere(db, "id=?", [id]))) throw new CouponError("NOT_FOUND");
  throw new CouponError("CONFLICT");
}

export async function listCoupons(): Promise<Coupon[]> {
  await initDb();
  // Kitchen number + Sadad txn for staff; coupons still store the SU- id used as Sadad ORDER_ID.
  // Paid use of a single-use code lives on its order; multi-use codes keep one row per order.
  const couponCols = COLUMNS.split(", ")
    .map((column) => `c.${column}`)
    .join(", ");
  const result = await db.execute(`
    SELECT ${couponCols},
      o.order_number AS linked_order_number,
      o.status AS linked_order_status,
      o.payment_method AS linked_order_payment_method,
      o.paid_at AS linked_order_paid_at,
      ${sadadTxnSql("COALESCE(c.redeemed_order_id, c.held_order_id)")} AS payment_reference,
      COALESCE(r.discounted, 0) + CASE WHEN c.status='redeemed'
        THEN COALESCE(json_extract(o.snapshot, '$.coupon.discountMinor'), 0) ELSE 0 END AS discounted_minor,
      COALESCE(r.sales, 0) + CASE WHEN c.status='redeemed' THEN COALESCE(o.total_minor, 0) ELSE 0 END AS attributed_sales_minor
    FROM coupons c
    LEFT JOIN orders o ON o.id = COALESCE(c.redeemed_order_id, c.held_order_id)
    LEFT JOIN (
      SELECT coupon_id, SUM(discount_minor) AS discounted, SUM(order_total_minor) AS sales
      FROM coupon_redemptions WHERE state='redeemed' GROUP BY coupon_id
    ) r ON r.coupon_id = c.id
    ORDER BY c.created_at DESC, c.id DESC
  `);
  return result.rows.map(couponFrom);
}

const UNPAID_ONLINE_ORDER = `paid_at IS NULL AND status='placed' AND payment_method IN ('sadad','mock')`;

export async function releaseHeldCoupon(
  id: string,
  now = new Date(),
): Promise<Coupon> {
  await initDb();
  const at = now.toISOString();
  return withWriteTransaction(async (tx) => {
    const current = await readWhere(tx, "id=?", [id]);
    if (!current) throw new CouponError("NOT_FOUND");
    if (!canCouponTransition(current.status, "available"))
      throw new CouponError("CONFLICT");
    if (current.heldOrderId) {
      const order = (
        await tx.execute({
          sql: "SELECT status, paid_at FROM orders WHERE id=?",
          args: [current.heldOrderId],
        })
      ).rows[0];
      const alreadyCancelled =
        order != null && order.paid_at == null && order.status === "cancelled";
      if (order && !alreadyCancelled) {
        const cancelled = await tx.execute({
          sql: `UPDATE orders SET status='cancelled', updated_at=?, closed_at=COALESCE(closed_at, ?) WHERE id=? AND ${UNPAID_ONLINE_ORDER}`,
          args: [at, at, current.heldOrderId],
        });
        if (Number(cancelled.rowsAffected) !== 1)
          throw new CouponError("CONFLICT");
        await tx.execute(cancelOpenAttemptsStatement(current.heldOrderId, at));
      }
    }
    const updated = (
      await tx.execute({
        sql: `UPDATE coupons SET ${releaseHeld.set} WHERE id=? AND ${releaseHeld.from} RETURNING ${COLUMNS}`,
        args: [at, id],
      })
    ).rows[0];
    if (!updated) throw new CouponError("CONFLICT");
    return couponFrom(updated);
  });
}

export async function disableCoupon(
  id: string,
  now = new Date(),
): Promise<Coupon> {
  await initDb();
  const at = now.toISOString();
  const updated = (
    await db.execute({
      sql: `UPDATE coupons SET ${disableAvailable.set}
      WHERE id=? AND ${disableAvailable.from} RETURNING ${COLUMNS}`,
      args: [at, at, id],
    })
  ).rows[0];
  if (updated) return couponFrom(updated);
  const row = await readWhere(db, "id=?", [id]);
  if (!row) throw new CouponError("NOT_FOUND");
  if (row.status === "disabled") return row;
  throw new CouponError("CONFLICT");
}

export async function previewCoupon(
  code: string,
  order: CouponOrder,
  now = new Date(),
) {
  await initDb();
  const { coupon, evaluation } = await evaluateByCode(db, code, order, now);
  const valid = requireValid(coupon, evaluation);
  const snapshot: CouponSnapshot = {
    code: valid.coupon.code,
    kind: valid.coupon.kind,
    value: valid.coupon.value,
    discountMinor: valid.discountMinor,
    ...(valid.coupon.maxDiscountMinor != null
      ? { maxDiscountMinor: valid.coupon.maxDiscountMinor }
      : {}),
  };
  return { ...valid, snapshot };
}

/**
 * Holds a code for an order inside the caller's write. Single-use codes move to held.
 * Multi-use codes count the use with a guarded increment, so concurrent claims never pass max_uses.
 */
export async function claimCouponOn(
  executor: Queryable,
  code: string,
  orderId: string,
  order: CouponOrder,
  now = new Date(),
): Promise<Coupon> {
  const normalized = validateManualCode(code);
  const at = now.toISOString();
  const other = (
    await executor.execute({
      sql: `SELECT code FROM coupons WHERE status='held' AND held_order_id=? AND code<>?
      UNION ALL SELECT c.code FROM coupon_redemptions r JOIN coupons c ON c.id=r.coupon_id
      WHERE r.order_id=? AND r.state<>'released' AND c.code<>?`,
      args: [orderId, normalized, orderId, normalized],
    })
  ).rows[0];
  if (other) throw new CouponError("CONFLICT");
  const { coupon, evaluation } = await evaluateByCode(
    executor,
    normalized,
    order,
    now,
  );
  if (coupon?.status === "held" && coupon.heldOrderId === orderId)
    return coupon;
  if (coupon?.usageMode === "multi") {
    const existing = (
      await executor.execute({
        sql: `SELECT 1 FROM coupon_redemptions WHERE order_id=? AND coupon_id=? AND state<>'released'`,
        args: [orderId, coupon.id],
      })
    ).rows[0];
    if (existing) return coupon;
  }
  const valid = requireValid(coupon, evaluation);
  if (valid.coupon.usageMode === "single") {
    const claimed = (
      await executor.execute({
        sql: `UPDATE coupons SET ${holdAvailable.set}
        WHERE id=? AND ${holdAvailable.from} AND paused_at IS NULL
        RETURNING ${COLUMNS}`,
        args: [orderId, at, at, valid.coupon.id],
      })
    ).rows[0];
    if (!claimed) throw new CouponError("UNAVAILABLE");
    return couponFrom(claimed);
  }
  const counted = (
    await executor.execute({
      sql: `UPDATE coupons SET uses_count=uses_count+1, updated_at=?
      WHERE id=? AND status='available' AND paused_at IS NULL AND (max_uses IS NULL OR uses_count < max_uses)
      RETURNING ${COLUMNS}`,
      args: [at, valid.coupon.id],
    })
  ).rows[0];
  if (!counted) throw new CouponError("USAGE_LIMIT_REACHED");
  await executor.execute({
    sql: `INSERT INTO coupon_redemptions
      (id, coupon_id, order_id, customer_phone, discount_minor, order_total_minor, state, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'held', ?, ?)`,
    args: [
      randomUUID(),
      valid.coupon.id,
      orderId,
      order.customerPhone || null,
      valid.discountMinor,
      valid.totalMinor,
      at,
      at,
    ],
  });
  return couponFrom(counted);
}

export async function claimCoupon(
  code: string,
  orderId: string,
  order: CouponOrder,
  now = new Date(),
): Promise<Coupon> {
  await initDb();
  return withWriteTransaction((tx) =>
    claimCouponOn(tx, code, orderId, order, now),
  );
}

/**
 * Last statements in a paid batch. A missing payment attempt updates zero rows, so these do not read changes().
 * A multi-use hold that expired before the payment landed is redeemed too, and takes its use again.
 */
export function redeemHeldCouponStatements(
  orderId: string,
  at: string,
): SqlStatement[] {
  const paid =
    "EXISTS (SELECT 1 FROM orders WHERE id=? AND paid_at IS NOT NULL)";
  return [
    {
      sql: `UPDATE coupons SET ${redeemHeld.set} WHERE ${redeemHeld.from} AND held_order_id=? AND ${paid}`,
      args: [orderId, at, at, orderId, orderId],
    },
    {
      sql: `UPDATE coupon_redemptions SET state='redeemed', updated_at=? WHERE order_id=? AND state IN ('held','released') AND ${paid}`,
      args: [at, orderId, orderId],
    },
  ];
}

export async function redeemCouponForOrder(
  orderId: string,
  now = new Date(),
): Promise<Coupon> {
  await initDb();
  const at = now.toISOString();
  const updated = (
    await db.execute({
      sql: `UPDATE coupons SET ${redeemHeld.set}
      WHERE ${redeemHeld.from} AND held_order_id=?
      RETURNING ${COLUMNS}`,
      args: [orderId, at, at, orderId],
    })
  ).rows[0];
  if (updated) return couponFrom(updated);
  const existing = await readWhere(
    db,
    `status='redeemed' AND redeemed_order_id=?`,
    [orderId],
  );
  if (existing) return existing;
  throw new CouponError("NOT_FOUND");
}

/** Frees a multi-use hold once its order is unpaid and cancelled or voided. Paid orders keep their redemption. */
export function releaseRedemptionStatement(
  orderId: string,
  at: string,
): SqlStatement {
  return {
    sql: `UPDATE coupon_redemptions SET state='released', updated_at=? WHERE order_id=? AND state='held'
      AND EXISTS (SELECT 1 FROM orders WHERE id=? AND paid_at IS NULL AND (status='cancelled' OR voided_at IS NOT NULL))`,
    args: [at, orderId, orderId],
  };
}

/**
 * Directly after the status write. A failed status write leaves changes() at 0, so a cancelled batch
 * does not free a single-use code it did not cancel; a multi-use hold checks the order itself.
 */
export function releaseCouponStatements(
  orderId: string,
  at: string,
): SqlStatement[] {
  return [
    {
      sql: `UPDATE coupons SET ${releaseHeld.set} WHERE ${releaseHeld.from} AND held_order_id=? AND changes()=1`,
      args: [at, orderId],
    },
    releaseRedemptionStatement(orderId, at),
  ];
}

export async function releaseStaleHolds(now: Date, ttlMs = HOLD_TTL_MS) {
  await initDb();
  return expireHeldByTtl(db, now, ttlMs);
}
