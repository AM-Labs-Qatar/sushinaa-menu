import { randomUUID } from "node:crypto";
import type { DbRow } from "@/cms/sql";
import { db } from "@/cms/db";
import { withWriteTransaction } from "@/cms/transaction";
import { auditInsert, type AuditContext } from "@/cms/audit";
import { initOrders } from "./checkout/repository";
import { CMS_KITCHEN, NOT_VOIDED } from "./visibility";
import { OrderError } from "./http";
import { branchClause, type BranchScope } from "./scope";
import { AUTO_PRINT_WINDOW_MS } from "./config";
import {
  activePrintableStatuses,
  printableStatuses,
  statusInSql,
} from "./status";
import { afterChange } from "./write";
import {
  amendedAutoClaimPredicate,
  autoClaimPredicate,
  autoClaimSetSql,
  claimStillLive,
  confirmPrintSetSql,
  manualClaimPredicate,
  reprintClaimPredicate,
  settlementAutoClaimPredicate,
  settlementClaimSetSql,
  settlementConfirmSetSql,
  settlementManualClaimPredicate,
  settlementReprintClaimPredicate,
} from "./print-claim";

export const PRINT_CLAIM_MS = 2 * 60 * 1000;
const printableSql = statusInSql(printableStatuses);
const activePrintableSql = statusInSql(activePrintableStatuses);

export type PrintClaimMode = "auto" | "manual" | "reprint" | "amended";
export type SettlementPrintMode = "auto" | "manual" | "reprint";

export async function claimPrint(
  scope: BranchScope,
  id: string,
  mode: PrintClaimMode,
  now = new Date(),
) {
  await initOrders();
  const branch = branchClause(scope);
  const claimId = randomUUID();
  const at = now.toISOString();
  const stale = new Date(now.getTime() - PRINT_CLAIM_MS).toISOString();
  const recent = new Date(now.getTime() - AUTO_PRINT_WINDOW_MS).toISOString();
  const predicate =
    mode === "auto"
      ? autoClaimPredicate(printableSql)
      : mode === "amended"
        ? amendedAutoClaimPredicate(activePrintableSql)
        : mode === "manual"
          ? manualClaimPredicate(printableSql)
          : reprintClaimPredicate(printableSql);
  const args =
    mode === "auto" || mode === "amended"
      ? [claimId, at, id, ...branch.args, stale, recent]
      : [claimId, at, id, ...branch.args, stale];
  const result = await db.execute({
    sql: `UPDATE orders SET ${autoClaimSetSql()} WHERE id=? AND ${branch.sql} AND ${predicate}`,
    args,
  });
  if (result.rowsAffected === 1) return { claimId };
  const row = (
    await db.execute({
      sql: `SELECT print_count, print_claimed_at FROM orders WHERE id=? AND ${branch.sql}`,
      args: [id, ...branch.args],
    })
  ).rows[0];
  if (!row) throw new OrderError("NOT_FOUND", 404);
  const claimedAt = row.print_claimed_at
    ? Date.parse(String(row.print_claimed_at))
    : 0;
  if (claimStillLive(claimedAt, now.getTime(), PRINT_CLAIM_MS))
    throw new OrderError("PRINT_IN_PROGRESS", 409);
  throw new OrderError("ALREADY_PRINTED", 409);
}

/**
 * Clear a print claim when printing or confirmation fails, so the order is not
 * stranded until PRINT_CLAIM_MS expires. Only clears if claimId still matches.
 */
export async function releasePrintClaim(
  scope: BranchScope,
  id: string,
  claimId: string,
) {
  await initOrders();
  const branch = branchClause(scope);
  const result = await db.execute({
    sql: `UPDATE orders SET print_claim_id=NULL, print_claimed_at=NULL
      WHERE id=? AND ${branch.sql} AND print_claim_id=?`,
    args: [id, ...branch.args, claimId],
  });
  return { released: result.rowsAffected === 1 };
}

export async function confirmPrint(
  scope: BranchScope,
  id: string,
  claimId: string,
  ctx: AuditContext,
  now = new Date(),
) {
  await initOrders();
  const branch = branchClause(scope);
  return withWriteTransaction(async (tx) => {
    const row = (
      await tx.execute({
        sql: `SELECT printed_at, print_count FROM orders WHERE id=? AND ${branch.sql} AND print_claim_id=?`,
        args: [id, ...branch.args, claimId],
      })
    ).rows[0];
    if (!row) throw new OrderError("STALE_CLAIM", 409);
    const at = now.toISOString();
    const reprint = row.printed_at != null;
    const count = Number(row.print_count) + 1;
    const result = await tx.batch([
      {
        sql: `UPDATE orders SET ${confirmPrintSetSql()} WHERE id=? AND ${branch.sql} AND print_claim_id=? AND ${NOT_VOIDED}`,
        args: [at, at, id, ...branch.args, claimId],
      },
      afterChange(
        auditInsert(ctx, {
          action: reprint ? "order.reprinted" : "order.printed",
          entityType: "order",
          entityId: id,
          diff: { count },
        }),
      ),
    ]);
    if (result[0].rowsAffected !== 1) throw new OrderError("STALE_CLAIM", 409);
    return { count, reprint };
  });
}

export async function claimSettlementPrint(
  scope: BranchScope,
  id: string,
  mode: SettlementPrintMode,
  now = new Date(),
) {
  await initOrders();
  const branch = branchClause(scope);
  const claimId = randomUUID();
  const at = now.toISOString();
  const stale = new Date(now.getTime() - PRINT_CLAIM_MS).toISOString();
  const predicate =
    mode === "reprint"
      ? settlementReprintClaimPredicate()
      : mode === "manual"
        ? settlementManualClaimPredicate()
        : settlementAutoClaimPredicate();
  const result = await db.execute({
    sql: `UPDATE orders SET ${settlementClaimSetSql()} WHERE id=? AND ${branch.sql} AND ${CMS_KITCHEN} AND ${predicate}`,
    args: [claimId, at, id, ...branch.args, stale],
  });
  if (result.rowsAffected === 1) return { claimId };
  const row = (
    await db.execute({
      sql: `SELECT settlement_printed_at, settlement_print_claimed_at FROM orders WHERE id=? AND ${branch.sql} AND ${CMS_KITCHEN}`,
      args: [id, ...branch.args],
    })
  ).rows[0];
  if (!row) throw new OrderError("NOT_FOUND", 404);
  const claimedAt = row.settlement_print_claimed_at
    ? Date.parse(String(row.settlement_print_claimed_at))
    : 0;
  if (claimStillLive(claimedAt, now.getTime(), PRINT_CLAIM_MS))
    throw new OrderError("PRINT_IN_PROGRESS", 409);
  throw new OrderError("ALREADY_PRINTED", 409);
}

export async function confirmSettlementPrint(
  scope: BranchScope,
  id: string,
  claimId: string,
  ctx: AuditContext,
  now = new Date(),
) {
  await initOrders();
  const branch = branchClause(scope);
  return withWriteTransaction(async (tx) => {
    const row = (
      await tx.execute({
        sql: `SELECT settlement_printed_at FROM orders WHERE id=? AND ${branch.sql} AND settlement_print_claim_id=?`,
        args: [id, ...branch.args, claimId],
      })
    ).rows[0];
    if (!row) throw new OrderError("STALE_CLAIM", 409);
    const at = now.toISOString();
    const reprint = row.settlement_printed_at != null;
    const result = await tx.batch([
      {
        sql: `UPDATE orders SET ${settlementConfirmSetSql()} WHERE id=? AND ${branch.sql} AND settlement_print_claim_id=? AND ${NOT_VOIDED}`,
        args: [at, id, ...branch.args, claimId],
      },
      afterChange(
        auditInsert(ctx, {
          action: reprint
            ? "order.settlement_reprinted"
            : "order.settlement_printed",
          entityType: "order",
          entityId: id,
        }),
      ),
    ]);
    if (result[0].rowsAffected !== 1) throw new OrderError("STALE_CLAIM", 409);
    return { reprint };
  });
}

export async function loadTicket(
  scope: BranchScope,
  id: string,
): Promise<DbRow> {
  await initOrders();
  const branch = branchClause(scope);
  const row = (
    await db.execute({
      sql: `SELECT * FROM orders WHERE id=? AND ${branch.sql} AND ${CMS_KITCHEN}`,
      args: [id, ...branch.args],
    })
  ).rows[0];
  if (!row) throw new OrderError("NOT_FOUND", 404);
  return row;
}
