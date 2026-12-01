import { randomUUID } from "node:crypto";
import type { SqlStatement } from "@/cms/sql";
import { db } from "@/cms/db";
import { auditInsert, type AuditContext } from "@/cms/audit";
import type { Role } from "@/cms/permissions";
import { OrderError } from "./http";
import { initOrders } from "./checkout/repository";
import { orderTenders } from "./orders";
import type { PaymentCorrectionInput } from "./contracts";
import { branchClause, type BranchScope } from "./scope";
import { CMS_KITCHEN, NOT_VOIDED } from "./visibility";
import { afterChange } from "./write";
import {
  paymentMethodFromTenders,
  validateTenders,
  type CounterPaymentMethod,
  type TenderLine,
} from "./counter-tender";

export type { PaymentCorrectionInput } from "./contracts";

/** Only orders settled at the counter carry tender lines to correct. */
const CORRECTABLE_METHODS = ["cash", "card", "split"] as const;

function isCorrectableMethod(value: string): value is CounterPaymentMethod {
  return (CORRECTABLE_METHODS as readonly string[]).includes(value);
}

function sameTenders(a: TenderLine[], b: TenderLine[]): boolean {
  return (
    a.length === b.length &&
    a.every((line, i) => line.kind === b[i].kind && line.amountMinor === b[i].amountMinor)
  );
}

/**
 * Statements to rewrite an order's tender lines and payment_method.
 * First statement is the guard: it only changes a row while the order is
 * still settled with the expected method. The audit row, the tender delete
 * and the tender inserts chain off it with changes()=1, so the whole
 * correction lands in one write batch or not at all. paid_at, status and
 * totals are untouched.
 * Server-only — do not import from client components.
 */
export function paymentCorrectionStatements(
  orderId: string,
  expectedMethod: CounterPaymentMethod,
  method: CounterPaymentMethod,
  before: TenderLine[],
  tenders: TenderLine[],
  reason: string,
  ctx: AuditContext,
  branchSql: string,
  branchArgs: (string | number)[],
): SqlStatement[] {
  const at = new Date().toISOString();
  return [
    {
      sql: `UPDATE orders SET payment_method=? WHERE id=? AND ${branchSql} AND ${CMS_KITCHEN} AND ${NOT_VOIDED} AND payment_method=? AND paid_at IS NOT NULL`,
      args: [method, orderId, ...branchArgs, expectedMethod],
    },
    afterChange(
      auditInsert(ctx, {
        action: "order.payment_method",
        entityType: "order",
        entityId: orderId,
        label: reason,
        diff: {
          paymentMethod: { from: expectedMethod, to: method },
          tenders: { from: before, to: tenders },
          reason,
        },
      }),
    ),
    {
      sql: `DELETE FROM order_tenders WHERE order_id=? AND changes()=1`,
      args: [orderId],
    },
    ...tenders.map((line) => ({
      sql: `INSERT INTO order_tenders (id, order_id, kind, amount_minor, card_last4, created_at)
        SELECT ?,?,?,?,?,? WHERE changes()=1`,
      args: [randomUUID(), orderId, line.kind, line.amountMinor, line.cardLast4 ?? null, at] as (string | number | null)[],
    })),
  ];
}

/**
 * Correct the recorded payment method of a settled counter order.
 * Admin only. Rewrites order_tenders and orders.payment_method atomically;
 * paid_at, status and totals are untouched. The reason is mandatory and the
 * before/after values land in the append-only audit log in the same batch.
 */
export async function correctPaymentMethod(
  scope: BranchScope,
  id: string,
  input: PaymentCorrectionInput,
  ctx: AuditContext,
  role: Role,
): Promise<void> {
  if (role !== "admin") throw new OrderError("FORBIDDEN", 403);
  const reason = input.reason.trim();
  if (!reason || reason.length > 200) throw new OrderError("INVALID", 400);
  await initOrders();
  const branch = branchClause(scope);
  const current = (
    await db.execute({
      sql: `SELECT total_minor, payment_method, paid_at FROM orders WHERE id=? AND ${branch.sql} AND ${CMS_KITCHEN}`,
      args: [id, ...branch.args],
    })
  ).rows[0];
  if (!current) throw new OrderError("NOT_FOUND", 404);
  const paidAt = typeof current.paid_at === "string" ? current.paid_at : null;
  const method = String(current.payment_method);
  if (!paidAt || !isCorrectableMethod(method)) throw new OrderError("INVALID", 409);
  const totalMinor = Number(current.total_minor);
  const tenders = validateTenders(input.tenders, totalMinor);
  const nextMethod = paymentMethodFromTenders(tenders);
  const before = await orderTenders(id);
  if (sameTenders(before, tenders)) throw new OrderError("INVALID", 400);
  const result = await db.batch(
    paymentCorrectionStatements(id, method, nextMethod, before, tenders, reason, ctx, branch.sql, branch.args),
    "write",
  );
  if (result[0].rowsAffected !== 1) {
    const visible = (
      await db.execute({
        sql: `SELECT id FROM orders WHERE id=? AND ${branch.sql}`,
        args: [id, ...branch.args],
      })
    ).rows[0];
    throw new OrderError(visible ? "STALE_STATUS" : "NOT_FOUND", visible ? 409 : 404);
  }
}
