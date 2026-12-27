import { carBrandName } from "./car-brands";
import { applyEdits, linesFromSnapshot, type ResolvedEdit } from "./edits";
import type { DbRow, SqlStatement } from "@/cms/sql";
import { db } from "@/cms/db";
import { withWriteTransaction } from "@/cms/transaction";
import { auditInsert, type AuditContext } from "@/cms/audit";
import { initOrders, hash, customerOrder } from "./checkout/repository";
import {
  activePrintableStatuses,
  activeStatuses,
  isPrintable,
  isTransitionEdge,
  printableStatuses,
  staffGroups,
  statusInSql,
  terminalStatuses,
  type OrderStatus,
  type StaffStatus,
} from "./status";
import {
  amendedAutoClaimPredicate,
  amendedWaitingPredicate,
  autoClaimPredicate,
} from "./print-claim";
import { PRINT_CLAIM_MS } from "./printing";
import type { Role } from "@/cms/permissions";
import type {
  OrderQuery,
  StatusInput,
  OrderSummary,
  OrderDetailData,
} from "./contracts";
import { voidNeedsRefundAttestation } from "./contracts";
import { OrderError } from "./http";
import type { BranchId } from "@/branches/branches";
import { branchClause, type BranchScope } from "./scope";
import { operationScope } from "./operations-calendar";
import {
  counterSettlementStatements,
  mockProvider,
  settlePayment,
} from "./payments";
import {
  effectiveOrderTenders,
  tendersRequiredForCollect,
  validateTenders,
} from "./counter-tender";
import { counterTenderSettlementStatements } from "./counter-tender-settle";
import { releaseCouponStatements } from "./coupons/repository";
import {
  assertSupervisorApprovalOn,
  markSupervisorApprovalUsedOn,
} from "./supervisor-approval";
import { AUTO_PRINT_WINDOW_MS, retentionCutoffIso } from "./config";
import { afterChange, throwStaleOrNotFound } from "./write";
import { CMS_KITCHEN, IS_VOIDED, NOT_VOIDED } from "./visibility";
import { isOrderSurface, ORDER_SURFACE_PICKUP } from "./surface";
import { clampHistoryFrom, historyLatestDate } from "./history-window";
import { isProductionDeployment } from "@/lib/deploy-env";

export { CMS_KITCHEN } from "./visibility";
const text = (v: unknown) => (typeof v === "string" ? v : "");
const nullable = (v: unknown) => (typeof v === "string" ? v : null);

function mapOrderEditMeta(
  editRows: readonly DbRow[],
  adjustmentRows: readonly DbRow[],
) {
  const edits = editRows.map((row) => ({
    kind: String(row.kind),
    lineId: row.line_id == null ? null : String(row.line_id),
    reasonCode: String(row.reason_code),
    note: row.note == null ? null : String(row.note),
  }));
  const adjustments = adjustmentRows.map((row) => ({
    id: String(row.id),
    amountMinor: Number(row.amount_minor),
    settledAt: nullable(row.settled_at),
    createdAt: String(row.created_at),
  }));
  const owedBackMinor = adjustments.reduce(
    (sum, item) => sum + (item.settledAt === null ? item.amountMinor : 0),
    0,
  );
  return { edits, owedBackMinor, adjustments };
}

export async function orderEditMeta(orderId: string) {
  const [editsRes, adjustmentsRes] = await db.batch(
    [
      {
        sql: "SELECT kind, line_id, reason_code, note FROM order_edits WHERE order_id=? ORDER BY created_at, id",
        args: [orderId],
      },
      {
        sql: "SELECT id, amount_minor, settled_at, created_at FROM order_adjustments WHERE order_id=? ORDER BY created_at, id",
        args: [orderId],
      },
    ],
    "read",
  );
  return mapOrderEditMeta(editsRes.rows, adjustmentsRes.rows);
}

const printableSql = statusInSql(printableStatuses);
const activePrintableSql = statusInSql(activePrintableStatuses);
/** Last kitchen status change; falls back to paid/created for rows without audit. */
const STATUS_AT_SQL = `COALESCE((SELECT MAX(at) FROM audit WHERE entity_type='order' AND entity_id=orders.id AND action='order.status'),paid_at,created_at)`;
const LIVE_SORT_SQL = "COALESCE(paid_at, created_at)";
const SUMMARY_COLUMNS =
  "id,branch_id,status,payment_method,paid_at,total_minor,created_at,customer_name,customer_phone,car_plate,order_number,print_count,printed_at,amended_at,customer_arrived_at,order_surface,created_by";

export function summary(row: DbRow): OrderSummary {
  const name =
    typeof row.customer_name === "string" && row.customer_name
      ? String(row.customer_name)
      : "—";
  const phone =
    typeof row.customer_phone === "string" && row.customer_phone
      ? String(row.customer_phone)
      : "—";
  const plate =
    typeof row.car_plate === "string" && row.car_plate
      ? String(row.car_plate)
      : "—";
  const surfaceRaw = row.order_surface;
  const orderSurface = isOrderSurface(surfaceRaw)
    ? surfaceRaw
    : ORDER_SURFACE_PICKUP;
  return {
    id: String(row.id),
    orderNumber: row.order_number == null ? null : Number(row.order_number),
    branchId: row.branch_id as BranchId,
    status: row.status as OrderStatus,
    paymentMethod: row.payment_method as OrderSummary["paymentMethod"],
    paidAt: nullable(row.paid_at),
    totalMinor: Number(row.total_minor),
    currency: "QAR",
    createdAt: String(row.created_at),
    name,
    phone,
    plate,
    printCount: Number(row.print_count ?? 0),
    printedAt: nullable(row.printed_at),
    arrivedAt: nullable(row.customer_arrived_at),
    amendedAt: nullable(row.amended_at),
    orderSurface,
    createdBy: nullable(row.created_by),
    voidedAt: nullable(row.voided_at),
    voidReason: nullable(row.void_reason),
    voidNote: nullable(row.void_note),
  };
}

/** The unprinted-backlog statement, submitted with the list batch below. */
function unprintedCountStatement(scope: BranchScope): SqlStatement {
  const branch = branchClause(scope);
  return {
    sql: `SELECT COUNT(*) AS n FROM orders WHERE ${CMS_KITCHEN} AND ${branch.sql} AND ${NOT_VOIDED} AND print_count=0 AND ${printableSql}`,
    args: branch.args,
  };
}

export async function listOrders(
  scope: BranchScope,
  query: OrderQuery,
  actorUsername?: string,
  options?: { includeAllLines?: boolean; now?: Date },
) {
  await initOrders();
  // Branch staff keep their server scope; only owners may narrow via query.branch.
  const selectedScope = operationScope(
    scope,
    scope.kind === "all" ? query.branch : undefined,
  );
  const branch = branchClause(selectedScope);
  const where = [CMS_KITCHEN, branch.sql];
  // Voided orders are hidden from the live and history lists by default;
  // the voided view shows only them.
  if (query.view === "voided") where.push(IS_VOIDED);
  else where.push(NOT_VOIDED);
  if (query.view === "active") where.push(statusInSql(activeStatuses));
  if (query.view === "history") where.push(statusInSql(terminalStatuses));
  const args: (string | number)[] = [...branch.args];
  if (query.surface === "pickup")
    where.push(`(COALESCE(order_surface, 'pickup') = 'pickup')`);
  if (query.surface === "staff") where.push(`(order_surface = 'staff')`);
  // mine=1 is a view preference only; username always comes from the session, never the client.
  if (query.mine === "1" && actorUsername) {
    where.push("created_by=?");
    args.push(actorUsername);
  }
  if (query.unprinted) where.push("print_count=0");
  if (query.status) {
    const states: readonly string[] =
      query.status in staffGroups
        ? staffGroups[query.status as StaffStatus]
        : [query.status];
    where.push(`status IN (${states.map(() => "?").join(",")})`);
    args.push(...states);
  }
  const dateColumn =
    query.view === "history"
      ? STATUS_AT_SQL
      : query.view === "voided"
        ? "voided_at"
        : "created_at";
  // History is a floor-ops window only; older closed rows stay in DB for audit.
  // The voided view is an audit view too, so it uses the same 31-day window.
  // The window is anchored to the caller's instant (real now by default) so
  // tests can pass their fixture instant instead of the wall clock.
  const windowNow = options?.now;
  const historyFrom =
    query.view === "history" || query.view === "voided"
      ? clampHistoryFrom(query.from, windowNow)
      : query.from;
  const historyTo =
    query.view === "history" || query.view === "voided"
      ? query.to && query.to <= historyLatestDate(windowNow)
        ? query.to
        : historyLatestDate(windowNow)
      : query.to;
  if (historyFrom) {
    where.push(`${dateColumn}>=?`);
    args.push(new Date(`${historyFrom}T00:00:00+03:00`).toISOString());
  }
  if (historyTo) {
    where.push(`${dateColumn}<?`);
    args.push(
      new Date(
        Date.parse(`${historyTo}T00:00:00+03:00`) + 86400000,
      ).toISOString(),
    );
  }
  if (query.q) {
    if (query.q.startsWith("SU-") && /^SU-[0-9a-f-]{36}$/.test(query.q)) {
      where.push("id=?");
      args.push(query.q);
    } else {
      const number =
        /^\d+$/.test(query.q) && Number.isSafeInteger(Number(query.q))
          ? Number(query.q)
          : -1;
      where.push(
        "(order_number=? OR instr(lower(COALESCE(customer_name,'')),lower(?))>0 OR instr(COALESCE(customer_phone,''),?)>0 OR instr(lower(COALESCE(car_plate,'')),lower(?))>0)",
      );
      args.push(number, query.q, query.q, query.q);
    }
  }
  let page = query.page;
  let followCursor = false;
  let backlogFromPre: number | null = null;
  if (query.since) {
    // Cursor polls resolve the cursor timestamp before assembling the page WHERE clause.
    const [backlogResult, cursorResult] = await db.batch(
      [
        unprintedCountStatement(selectedScope),
        {
          sql: `SELECT ${LIVE_SORT_SQL} AS sort_at, id FROM orders WHERE id=? AND ${branch.sql}`,
          args: [query.since, ...branch.args],
        },
      ],
      "read",
    );
    backlogFromPre = Number(backlogResult.rows[0].n);
    const cursor = cursorResult?.rows[0];
    if (cursor) {
      followCursor = true;
      where.push(`${LIVE_SORT_SQL}>=?`);
      args.push(String(cursor.sort_at));
      where.push(`(${LIVE_SORT_SQL}>? OR (${LIVE_SORT_SQL}=? AND id>?))`);
      args.push(String(cursor.sort_at), String(cursor.sort_at), query.since);
    } else {
      page = 1;
    }
  }
  const predicate = where.join(" AND ");
  // Live + history both newest-first. Live uses kitchen arrival (paid/created); history uses last status change; voided uses void time.
  const orderBy =
    query.view === "history"
      ? STATUS_AT_SQL
      : query.view === "voided"
        ? "voided_at"
        : LIVE_SORT_SQL;
  const nowMs = Date.now();
  const stale = new Date(nowMs - PRINT_CLAIM_MS).toISOString();
  const cutoff = new Date(nowMs - AUTO_PRINT_WINDOW_MS).toISOString();
  // Read the page rows, counts, backlog, and auto-print lookups in one read batch
  // (one round trip without a cursor; two total when resolving a cursor).
  const batchStatements: SqlStatement[] = [
    {
      sql: `SELECT ${SUMMARY_COLUMNS},updated_at,snapshot,instructions,voided_at,void_reason,void_note, ${STATUS_AT_SQL} status_at FROM orders WHERE ${branch.sql} AND ${predicate} ORDER BY ${orderBy} DESC, order_number DESC, id DESC LIMIT ? OFFSET ?`,
      args: [
        ...branch.args,
        ...args,
        query.limit + 1,
        (page - 1) * query.limit,
      ],
    },
  ];
  let backlogIndex = -1;
  if (backlogFromPre === null) {
    backlogIndex = batchStatements.length;
    batchStatements.push(unprintedCountStatement(selectedScope));
  }
  let countIndex = -1;
  let arrivedIndex = -1;
  let amendedIndex = -1;
  if (followCursor) {
    countIndex = batchStatements.length;
    batchStatements.push({
      sql: `SELECT COUNT(*) AS n FROM orders WHERE ${branch.sql} AND ${predicate}`,
      args: [...branch.args, ...args],
    });
  }
  if (query.arrivedSince) {
    arrivedIndex = batchStatements.length;
    batchStatements.push({
      sql: `SELECT COUNT(*) AS n FROM orders WHERE ${CMS_KITCHEN} AND ${branch.sql} AND ${NOT_VOIDED} AND customer_arrived_at>?`,
      args: [...branch.args, query.arrivedSince],
    });
  }
  if (query.amendedSince) {
    amendedIndex = batchStatements.length;
    batchStatements.push({
      sql: `SELECT COUNT(*) AS n FROM orders WHERE ${CMS_KITCHEN} AND ${branch.sql} AND ${NOT_VOIDED} AND ${statusInSql(activeStatuses)} AND amended_at>?`,
      args: [...branch.args, query.amendedSince],
    });
  }
  const autoPrintIndex = batchStatements.length;
  batchStatements.push({
    sql: `SELECT ${SUMMARY_COLUMNS}
      FROM orders WHERE ${CMS_KITCHEN} AND ${branch.sql} AND ${autoClaimPredicate(printableSql)}
      ORDER BY ${LIVE_SORT_SQL}, id`,
    args: [...branch.args, stale, cutoff],
  });
  const amendedAutoPrintIndex = batchStatements.length;
  batchStatements.push({
    sql: `SELECT ${SUMMARY_COLUMNS}
      FROM orders WHERE ${CMS_KITCHEN} AND ${branch.sql} AND ${amendedAutoClaimPredicate(activePrintableSql)}
      ORDER BY amended_at, id`,
    args: [...branch.args, stale, cutoff],
  });
  const amendedPendingIndex = batchStatements.length;
  batchStatements.push({
    sql: `SELECT COUNT(*) AS n FROM orders WHERE ${CMS_KITCHEN} AND ${branch.sql} AND ${amendedWaitingPredicate(activePrintableSql)}`,
    args: [...branch.args, cutoff],
  });
  const results = await db.batch(batchStatements, "read");
  const rows = results[0];
  const backlog = backlogFromPre ?? Number(results[backlogIndex].rows[0].n);
  const count = countIndex >= 0 ? Number(results[countIndex].rows[0].n) : 0;
  const arrivedCount =
    arrivedIndex >= 0 ? Number(results[arrivedIndex].rows[0].n) : 0;
  const amendedCount =
    amendedIndex >= 0 ? Number(results[amendedIndex].rows[0].n) : 0;
  const autoPrint = results[autoPrintIndex].rows.map((row) => summary(row));
  const amendedAutoPrint = results[amendedAutoPrintIndex].rows.map((row) =>
    summary(row),
  );
  const amendedPendingCount = Number(results[amendedPendingIndex].rows[0].n);
  const visible = rows.rows.slice(0, query.limit);
  const edits = new Map<string, ResolvedEdit[]>();
  if (visible.length) {
    const result = await db.execute({
      sql: `SELECT order_id,payload FROM order_edits WHERE order_id IN (${visible.map(() => "?").join(",")}) ORDER BY created_at,id`,
      args: visible.map((row) => String(row.id)),
    });
    for (const row of result.rows) {
      const id = String(row.order_id);
      edits.set(id, [
        ...(edits.get(id) ?? []),
        JSON.parse(String(row.payload)) as ResolvedEdit,
      ]);
    }
  }
  const summaries = visible.map((row) => {
    const snapshot = JSON.parse(String(row.snapshot));
    const lines = applyEdits(
      linesFromSnapshot(snapshot.lines ?? []),
      edits.get(String(row.id)) ?? [],
    ).lines.filter((line) => !line.voided);
    return {
      ...summary(row),
      updatedAt: String(row.updated_at ?? row.created_at),
      statusAt: String(row.status_at ?? row.created_at),
      brandId: String(snapshot.customer?.brand ?? ""),
      items: lines.slice(0, 3).map((line) => ({
        dishId: line.dishId,
        name: line.name,
        nameAr: line.nameAr,
        quantity: line.quantity,
        selection: line.selection,
      })),
      ...(options?.includeAllLines ? { lines } : {}),
      itemCount: lines.reduce((sum, line) => sum + line.quantity, 0),
      hasNotes:
        lines.some((line) => Boolean(line.note)) || Boolean(row.instructions),
    };
  });
  return {
    rows: summaries,
    more: rows.rows.length > query.limit,
    page,
    newCount: count,
    arrivedCount,
    amendedCount,
    unprintedCount: backlog,
    autoPrint,
    amendedAutoPrint,
    amendedPendingCount,
  };
}

export async function detailOrder(
  scope: BranchScope,
  id: string,
): Promise<OrderDetailData> {
  await initOrders();
  const branch = branchClause(scope);
  const row = (
    await db.execute({
      sql: `SELECT * FROM orders WHERE id=? AND ${branch.sql} AND ${CMS_KITCHEN}`,
      args: [id, ...branch.args],
    })
  ).rows[0];
  if (!row) throw new OrderError("NOT_FOUND", 404);
  const [historyRes, editsRes, adjustmentsRes, tendersRes] = await db.batch(
    [
      {
        sql: "SELECT at,diff,label FROM audit WHERE entity_type='order' AND entity_id=? AND action='order.status' ORDER BY at DESC, id DESC",
        args: [id],
      },
      {
        sql: "SELECT payload, kind, line_id, reason_code, note FROM order_edits WHERE order_id=? ORDER BY created_at, id",
        args: [id],
      },
      {
        sql: "SELECT id, amount_minor, settled_at, created_at FROM order_adjustments WHERE order_id=? ORDER BY created_at, id",
        args: [id],
      },
      {
        sql: "SELECT kind, amount_minor, card_last4 FROM order_tenders WHERE order_id=? ORDER BY position, created_at, id",
        args: [id],
      },
    ],
    "read",
  );
  const history = historyRes.rows;
  const snapshot = JSON.parse(String(row.snapshot));
  const brandId = text(snapshot.customer?.brand);
  const brand = carBrandName(brandId);
  delete snapshot.customer;
  const resolvedEdits = editsRes.rows.map(
    (editRow) => JSON.parse(String(editRow.payload)) as ResolvedEdit,
  );
  const projected = applyEdits(
    linesFromSnapshot(snapshot.lines ?? []),
    resolvedEdits,
  );
  const meta = mapOrderEditMeta(editsRes.rows, adjustmentsRes.rows);
  const rawTenders = tendersRes.rows.map((tenderRow) => ({
    kind: String(tenderRow.kind) as "cash" | "card",
    amountMinor: Number(tenderRow.amount_minor),
    ...(typeof tenderRow.card_last4 === "string" && tenderRow.card_last4
      ? { cardLast4: tenderRow.card_last4 }
      : {}),
  }));
  const paymentMethod = String(row.payment_method);
  const paidAt = nullable(row.paid_at);
  const tenders = effectiveOrderTenders(
    paymentMethod,
    paidAt,
    Number(row.total_minor),
    rawTenders,
  );
  return {
    ...summary(row),
    brandId,
    contactRevealed: true,
    snapshot,
    amendedAt: nullable(row.amended_at),
    originalTotalMinor: Number(snapshot.totalMinor ?? row.total_minor),
    currentLines: projected.lines,
    discounts: projected.discounts,
    edits: meta.edits,
    owedBackMinor: meta.owedBackMinor,
    adjustments: meta.adjustments,
    tenders,
    tendersRequired: tendersRequiredForCollect(paymentMethod, paidAt),
    settlementPrintedAt: nullable(row.settlement_printed_at),
    customer: {
      name: text(row.customer_name),
      phone: text(row.customer_phone),
      plate: text(row.car_plate),
      colour: text(row.car_colour),
      brand,
      car: text(row.car_model),
      instructions: text(row.instructions),
    },
    history: history.map((h) => ({
      at: String(h.at),
      ...JSON.parse(String(h.diff)).status,
      reason: nullable(h.label),
    })),
  };
}

export async function transitionOrder(
  scope: BranchScope,
  id: string,
  input: StatusInput,
  ctx: AuditContext,
  now = new Date(),
  role: Role = "branch_staff",
  approvalToken?: string,
  paidBy?: string,
  approvalActor?: string,
) {
  await initOrders();
  const branch = branchClause(scope);
  if (
    input.to === "refunded" &&
    role !== "admin" &&
    input.expected !== "completed"
  )
    throw new OrderError("FORBIDDEN", 403);
  if (!isTransitionEdge(input.expected, input.to))
    throw new OrderError("INVALID_TRANSITION", 409);
  if (
    input.to === "refunded" &&
    isProductionDeployment() &&
    input.expected !== "completed"
  )
    throw new OrderError("INVALID_TRANSITION", 409);
  const at = now.toISOString();
  const current = (
    await db.execute({
      sql: `SELECT total_minor, payment_method, paid_at, status FROM orders WHERE id=? AND ${branch.sql} AND ${CMS_KITCHEN}`,
      args: [id, ...branch.args],
    })
  ).rows[0];
  if (!current) throw new OrderError("NOT_FOUND", 404);
  if (input.to === "refunded") {
    if (
      voidNeedsRefundAttestation({
        paymentMethod: String(current.payment_method),
        paidAt: nullable(current.paid_at),
        status: String(current.status),
      }) &&
      input.refundHandled !== true
    ) {
      throw new OrderError("REFUND_REQUIRED", 409);
    }
  }
  const totalMinor = Number(current.total_minor);
  const completed = input.to === "completed";
  const needsTender =
    completed &&
    tendersRequiredForCollect(
      String(current.payment_method),
      nullable(current.paid_at),
    );
  const tenderLines = needsTender
    ? validateTenders(input.tenders ?? [], totalMinor)
    : null;
  const recordPickupPayment =
    completed &&
    input.recordPayment === true &&
    String(current.payment_method) === "pay_at_pickup";
  if (
    completed &&
    !nullable(current.paid_at) &&
    !needsTender &&
    !recordPickupPayment
  ) {
    throw new OrderError("INVALID_TRANSITION", 409);
  }
  const allowUnpaidComplete = Number(
    Boolean(recordPickupPayment || tenderLines),
  );
  // Validate staff cancel/refund approval inside the write transaction and burn it
  // only after the conditional status update applies, so a 409 never wastes the token.
  const needsApproval =
    role !== "admin" && (input.to === "cancelled" || input.to === "refunded");
  await withWriteTransaction(async (tx) => {
    const approvalId = needsApproval
      ? await assertSupervisorApprovalOn(tx, {
          token: approvalToken,
          action: input.to === "cancelled" ? "cancel" : "refund",
          orderId: id,
          branchId: scope.kind === "branch" ? scope.branchId : "",
          actor: approvalActor ?? ctx.actor ?? "",
        })
      : null;
    const result = await tx.batch([
      {
        sql: `UPDATE orders SET status=?, updated_at=?,
          closed_at=CASE WHEN ? IN ('completed','cancelled','refunded') THEN COALESCE(closed_at, ?) ELSE closed_at END,
          refunded_at=CASE WHEN ?='refunded' THEN COALESCE(refunded_at, ?) ELSE refunded_at END,
          paid_by=CASE WHEN ?='completed' THEN COALESCE(?, paid_by) ELSE paid_by END
          WHERE id=? AND ${branch.sql} AND status=? AND ${CMS_KITCHEN} AND ${NOT_VOIDED}
          AND total_minor=?
          AND (?!='refunded' OR paid_at IS NOT NULL)
          AND (?!='completed' OR paid_at IS NOT NULL OR ?=1)`,
        args: [
          input.to,
          at,
          input.to,
          at,
          input.to,
          at,
          input.to,
          paidBy ?? ctx.actor ?? null,
          id,
          ...branch.args,
          input.expected,
          totalMinor,
          input.to,
          input.to,
          allowUnpaidComplete,
        ],
      },
      afterChange(
        auditInsert(ctx, {
          action: "order.status",
          entityType: "order",
          entityId: id,
          label:
            input.to === "cancelled" || input.to === "refunded"
              ? input.reason
              : undefined,
          diff: {
            status: { from: input.expected, to: input.to },
            ...(input.to === "refunded"
              ? {
                  refund: {
                    reason: input.reason,
                    note: input.note ?? "",
                    ...(input.refundHandled ? { refundHandled: true } : {}),
                  },
                }
              : {}),
            ...(completed
              ? {
                  settledMinor: totalMinor,
                  paidBy: paidBy ?? ctx.actor ?? null,
                }
              : {}),
            ...(tenderLines ? { tenders: tenderLines } : {}),
          },
        }),
      ),
      ...(recordPickupPayment ? counterSettlementStatements(id, at) : []),
      ...(tenderLines
        ? counterTenderSettlementStatements(id, at, tenderLines)
        : []),
      ...(input.to === "cancelled" ? releaseCouponStatements(id, at) : []),
    ]);
    if (result[0].rowsAffected !== 1) await throwStaleOrNotFound(tx, scope, id);
    if (approvalId)
      await markSupervisorApprovalUsedOn(tx, approvalId, Date.now());
  });
}

export async function payMock(
  id: string,
  session: string | null,
  now = new Date(),
) {
  if (isProductionDeployment()) throw new OrderError("NOT_FOUND", 404);
  await initOrders();
  const current = await customerOrder(id, session);
  if (current.paymentMethod !== "mock")
    throw new OrderError("INVALID_PAYMENT", 409);
  if (current.paymentStatus === "paid") return current;
  if (current.paymentStatus === "expired") throw new OrderError("EXPIRED", 409);
  const settled = await settlePayment(
    id,
    mockProvider.eventFor(id),
    { sessionHash: hash(session!), method: "mock" },
    now,
  );
  const latest = await customerOrder(id, session);
  if (!settled && latest.paymentStatus !== "paid")
    throw new OrderError("STALE_STATUS", 409);
  return latest;
}

/** Removes retained customer data. Reads do not call this. Eligibility uses closed_at + ORDER_RETENTION_DAYS. */
export async function purgeOrders(now = new Date(), limit = 100) {
  await initOrders();
  const cutoff = retentionCutoffIso(now);
  const rows = (
    await db.execute({
      sql: `SELECT id,snapshot FROM orders
      WHERE closed_at<=?
        AND (${statusInSql(terminalStatuses)} OR voided_at IS NOT NULL)
        AND customer_phone IS NOT NULL
      LIMIT ?`,
      args: [cutoff, limit],
    })
  ).rows;
  for (const row of rows) {
    const snapshot = JSON.parse(String(row.snapshot));
    snapshot.customer = null;
    snapshot.lines = snapshot.lines.map((line: Record<string, unknown>) => ({
      ...line,
      note: "",
    }));
    await db.execute({
      sql: `UPDATE orders SET customer_name=NULL,customer_phone=NULL,car_plate=NULL,car_colour=NULL,car_model=NULL,instructions=NULL,snapshot=?
        WHERE id=? AND closed_at<=? AND customer_phone IS NOT NULL`,
      args: [JSON.stringify(snapshot), String(row.id), cutoff],
    });
  }
  return rows.length;
}

export async function runScheduledPurge(
  deadline = Date.now() + 20_000,
  now = new Date(),
) {
  let count = 0;
  while (Date.now() < deadline) {
    const batch = await purgeOrders(now, 100);
    count += batch;
    if (batch < 100) break;
  }
  if (count > 0) {
    await db.execute(
      auditInsert(
        { actor: "cron", ip: null, userAgent: null },
        { action: "orders.purged", entityType: "order", diff: { count } },
      ),
    );
  }
  return count;
}

export { isPrintable };
