import { withWriteTransaction } from "@/cms/transaction";
import { auditInsert, type AuditContext } from "@/cms/audit";
import type { Role } from "@/cms/permissions";
import { OrderError } from "./http";
import { initOrders } from "./checkout/repository";
import type { PaymentCorrectionInput } from "./contracts";
import { branchClause, type BranchScope } from "./scope";
import { CMS_KITCHEN, NOT_VOIDED } from "./visibility";
import { afterChange, throwStaleOrNotFound } from "./write";
import { orderTenders, storedTenderInserts } from "./counter-tender-settle";
import {
  effectiveOrderTenders,
  isCounterPaymentMethod,
  paymentMethodFromTenders,
  validateTenders,
  type TenderLine,
} from "./counter-tender";

export type { PaymentCorrectionInput } from "./contracts";

function sameTenders(a: TenderLine[], b: TenderLine[]): boolean {
  return (
    a.length === b.length &&
    a.every((line, i) =>
      line.kind === b[i].kind
      && line.amountMinor === b[i].amountMinor
      && (line.cardLast4 ?? null) === (b[i].cardLast4 ?? null)
    )
  );
}

/**
 * Correct the recorded payment method of a settled counter order.
 * Admin only. Rewrites order_tenders and orders.payment_method atomically inside
 * one write transaction; paid_at, status and totals are untouched.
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
  await withWriteTransaction(async (tx) => {
    const current = (
      await tx.execute({
        sql: `SELECT total_minor, payment_method, paid_at FROM orders WHERE id=? AND ${branch.sql} AND ${CMS_KITCHEN}`,
        args: [id, ...branch.args],
      })
    ).rows[0];
    if (!current) throw new OrderError("NOT_FOUND", 404);
    const paidAt = typeof current.paid_at === "string" ? current.paid_at : null;
    const method = String(current.payment_method);
    if (!paidAt || !isCounterPaymentMethod(method)) throw new OrderError("INVALID", 409);
    const totalMinor = Number(current.total_minor);
    const tenders = validateTenders(input.tenders, totalMinor);
    const nextMethod = paymentMethodFromTenders(tenders);
    const stored = await orderTenders(id, tx);
    const before = effectiveOrderTenders(method, paidAt, totalMinor, stored);
    if (sameTenders(before, tenders)) throw new OrderError("INVALID", 400);

    const updated = await tx.execute({
      sql: `UPDATE orders SET payment_method=? WHERE id=? AND ${branch.sql} AND ${CMS_KITCHEN} AND ${NOT_VOIDED} AND payment_method=? AND paid_at IS NOT NULL`,
      args: [nextMethod, id, ...branch.args, method],
    });
    if (updated.rowsAffected !== 1) await throwStaleOrNotFound(tx, scope, id);

    const at = new Date().toISOString();
    await tx.batch([
      afterChange(
        auditInsert(ctx, {
          action: "order.payment_method",
          entityType: "order",
          entityId: id,
          label: reason,
          diff: {
            paymentMethod: { from: method, to: nextMethod },
            tenders: { from: before, to: tenders },
            reason,
          },
        }),
      ),
      { sql: `DELETE FROM order_tenders WHERE order_id=?`, args: [id] },
      ...storedTenderInserts(id, at, tenders, false),
    ]);
  });
}
