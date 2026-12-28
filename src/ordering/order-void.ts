import type { SqlStatement } from "@/cms/sql";
import { db } from "@/cms/db";
import { withWriteTransaction } from "@/cms/transaction";
import { auditInsert, type AuditContext } from "@/cms/audit";
import type { Role } from "@/cms/permissions";
import { OrderError } from "./http";
import { initOrders } from "./checkout/repository";
import type { VoidOrderInput, VoidReasonCode } from "./contracts";
import { voidNeedsRefundAttestation, voidReasonCodes } from "./contracts";
import { assertSupervisorApprovalOn, markSupervisorApprovalUsedOn } from "./supervisor-approval";
import { branchClause, type BranchScope } from "./scope";
import { CMS_KITCHEN, NOT_VOIDED } from "./visibility";
import { afterChange, throwStaleOrNotFound } from "./write";
import { releaseCouponStatements } from "./coupons/repository";

export type { VoidOrderInput, VoidReasonCode } from "./contracts";

/**
 * Statements to void an invoice: a soft delete only, never a hard delete.
 * First statement is the guard: it only marks a row while the order is
 * still live (not voided, not cancelled). The audit row and the held-coupon
 * release chain off it with changes()=1, so the whole void lands in one
 * write batch or not at all. Status, totals and payment fields are
 * untouched; the order keeps its history and stays in the database.
 * Server-only — do not import from client components.
 */
export function voidOrderStatements(
  orderId: string,
  reason: VoidReasonCode,
  note: string,
  refundHandled: boolean,
  ctx: AuditContext,
  branchSql: string,
  branchArgs: (string | number)[],
): SqlStatement[] {
  const at = new Date().toISOString();
  return [
    {
      sql: `UPDATE orders SET voided_at=?, void_reason=?, void_note=?, closed_at=COALESCE(closed_at, ?) WHERE id=? AND ${branchSql} AND ${CMS_KITCHEN} AND ${NOT_VOIDED} AND status<>'cancelled'`,
      args: [at, reason, note || null, at, orderId, ...branchArgs] as (string | number | null)[],
    },
    afterChange(
      auditInsert(ctx, {
        action: "order.voided",
        entityType: "order",
        entityId: orderId,
        label: reason,
        diff: { void: { reason, note, ...(refundHandled ? { refundHandled: true } : {}) } },
      }),
    ),
    ...releaseCouponStatements(orderId, at),
  ];
}

/**
 * Void an invoice with a reason. Admins can void any eligible order; other
 * staff can void only a completed order, with supervisor approval. The order stays in the
 * database with void metadata, is hidden from lists, sales and exports by
 * default, and is visible in the admin voided view and the audit log.
 * Sadad-paid orders must have the money handled first: a Sadad payment
 * refunded in the app needs nothing more, otherwise the admin attests the
 * Sadad refund was handled outside the app (refundHandled) and the
 * attestation is recorded in the audit log.
 */
export async function voidOrder(
  scope: BranchScope,
  id: string,
  input: VoidOrderInput,
  ctx: AuditContext,
  role: Role,
  approvalToken?: string,
  approvalActor?: string,
): Promise<void> {
  const reason = input.reason;
  if (!(voidReasonCodes as readonly string[]).includes(reason)) throw new OrderError("INVALID", 400);
  const note = (input.note ?? "").trim();
  if (reason === "other" && !note) throw new OrderError("INVALID", 400);
  if (note.length > 200) throw new OrderError("INVALID", 400);
  await initOrders();
  const branch = branchClause(scope);
  const current = (
    await db.execute({
      sql: `SELECT status, payment_method, paid_at, voided_at FROM orders WHERE id=? AND ${branch.sql} AND ${CMS_KITCHEN}`,
      args: [id, ...branch.args],
    })
  ).rows[0];
  if (!current) throw new OrderError("NOT_FOUND", 404);
  if (role !== "admin" && String(current.status) !== "completed") throw new OrderError("FORBIDDEN", 403);
  if (typeof current.voided_at === "string" && current.voided_at) throw new OrderError("INVALID", 409);
  if (String(current.status) === "cancelled") throw new OrderError("INVALID", 409);
  const paidAt = typeof current.paid_at === "string" ? current.paid_at : null;
  const refundHandled = input.refundHandled === true;
  if (voidNeedsRefundAttestation({ paymentMethod: String(current.payment_method), paidAt, status: String(current.status) }) && !refundHandled) {
    throw new OrderError("REFUND_REQUIRED", 409);
  }
  await withWriteTransaction(async (tx) => {
    const approvalId = role !== "admin"
      ? await assertSupervisorApprovalOn(tx, {
        token: approvalToken,
        action: "void_completed",
        orderId: id,
        branchId: scope.kind === "branch" ? scope.branchId : "",
        actor: approvalActor ?? ctx.actor ?? "",
      })
      : null;
    const result = await tx.batch(
      voidOrderStatements(id, reason, note, refundHandled, ctx, branch.sql, branch.args),
    );
    if (result[0].rowsAffected !== 1) await throwStaleOrNotFound(tx, scope, id);
    if (approvalId) await markSupervisorApprovalUsedOn(tx, approvalId, Date.now());
  });
}
