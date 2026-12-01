import { randomUUID } from "node:crypto";
import type { SqlStatement } from "@/cms/sql";
import { db } from "@/cms/db";
import { auditInsert, type AuditContext } from "@/cms/audit";
import type { Role } from "@/cms/permissions";
import { OrderError } from "./http";
import { initOrders } from "./checkout/repository";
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

/** Only orders settled at the counter carry editable tender methods. */
const CORRECTABLE_METHODS = ["cash", "card", "split", "sadad_app"] as const;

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
  const tx = await db.transaction("write");
  let committed = false;
  try {
    const current = (
      await tx.execute({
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
    const storedRows = (
      await tx.execute({
        sql: "SELECT kind, amount_minor, card_last4 FROM order_tenders WHERE order_id=? ORDER BY created_at, id",
        args: [id],
      })
    ).rows;
    const stored: TenderLine[] = storedRows.map((row) => ({
      kind: String(row.kind) as TenderLine["kind"],
      amountMinor: Number(row.amount_minor),
      ...(typeof row.card_last4 === "string" && row.card_last4 ? { cardLast4: row.card_last4 } : {}),
    }));
    const before =
      method === "sadad_app" && stored.length === 0 && totalMinor > 0
        ? [{ kind: "sadad_app" as const, amountMinor: totalMinor }]
        : stored;
    if (sameTenders(before, tenders)) throw new OrderError("INVALID", 400);

    const updated = await tx.execute({
      sql: `UPDATE orders SET payment_method=? WHERE id=? AND ${branch.sql} AND ${CMS_KITCHEN} AND ${NOT_VOIDED} AND payment_method=? AND paid_at IS NOT NULL`,
      args: [nextMethod, id, ...branch.args, method],
    });
    if (updated.rowsAffected !== 1) {
      const visible = (
        await tx.execute({
          sql: `SELECT id FROM orders WHERE id=? AND ${branch.sql}`,
          args: [id, ...branch.args],
        })
      ).rows[0];
      throw new OrderError(visible ? "STALE_STATUS" : "NOT_FOUND", visible ? 409 : 404);
    }

    const at = new Date().toISOString();
    const tenderInserts: SqlStatement[] = tenders
      .filter((line) => line.kind === "cash" || line.kind === "card")
      .map((line) => ({
        sql: `INSERT INTO order_tenders (id, order_id, kind, amount_minor, card_last4, created_at)
          VALUES (?,?,?,?,?,?)`,
        args: [randomUUID(), id, line.kind, line.amountMinor, line.cardLast4 ?? null, at] as (string | number | null)[],
      }));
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
      ...tenderInserts,
    ]);
    await tx.commit();
    committed = true;
  } finally {
    if (!committed) await tx.rollback().catch(() => undefined);
    tx.close();
  }
}
