import { randomUUID } from 'node:crypto';
import type { DbRow } from '@/cms/sql';
import { db, type SqlStatement } from '@/cms/db';
import { withWriteTransaction } from '@/cms/transaction';
import { auditInsert, type AuditContext } from '@/cms/audit';
import { BRANCHES, type BranchId } from '@/branches/branches';
import type { Role } from '@/cms/permissions';
import { initOrders } from './checkout/repository';
import { OrderError } from './http';
import { branchClause, type BranchScope } from './scope';
import { CMS_KITCHEN, NOT_CANCELLED, NOT_VOIDED } from './visibility';
import { activeStatuses, statusInSql } from './status';
import { sadadTxnSql } from './ledger';
import { afterChange } from './write';
import { loadPosShiftSettings, parsePosShiftSettingsRow, POS_SHIFT_SETTINGS_SQL } from './shift-settings';
import { sendOwnerDayCloseEmail, type DayEmailStatus } from './owner-day-email';
import { assertSupervisorApprovalOn, markSupervisorApprovalUsedOn } from './supervisor-approval';
import {
  computeDaySummary,
  computeShiftSummary,
  denominationTotalMinor,
  exceedsVarianceAlert,
  normalizeDaySummary,
  normalizeShiftSummary,
  parseDenominationBreakdown,
  qatarBusinessDate,
  type DaySummary,
  type DenominationBreakdown,
  type ShiftCashMovementKind,
  type ShiftCashMovementLine,
  type ShiftOrderFact,
  type ShiftSummary,
  type ShiftTenderFact,
} from './shift-math';

export type ShiftRecord = {
  id: string;
  branchId: BranchId;
  businessDate: string;
  status: 'open' | 'closed';
  openedAt: string;
  openedBy: string;
  openingFloatMinor: number;
  closedAt: string | null;
  closedBy: string | null;
  countedCashMinor: number | null;
  closeNote: string | null;
  openingFloatDenominations: DenominationBreakdown | null;
  countedDenominations: DenominationBreakdown | null;
  summary: ShiftSummary | null;
};

export type BusinessDayClose = {
  id: string;
  branchId: BranchId;
  businessDate: string;
  closedAt: string;
  closedBy: string;
  summary: DaySummary;
  emailStatus: DayEmailStatus | null;
  emailDetail: string | null;
};

/** Safe operational status when the business day is closed (no financial totals). */
export type DayClosedInfo = {
  id: string;
  businessDate: string;
  closedAt: string;
  closedBy: string;
};

export type ShiftState = {
  branchId: BranchId;
  businessDate: string;
  openShift: ShiftRecord | null;
  dayClosed: DayClosedInfo | null;
  previousClosingCashMinor: number | null;
};

const VALID_ORDER = NOT_CANCELLED;

function resolveBranchId(scope: BranchScope, requested?: string): BranchId {
  if (scope.kind === 'none') throw new OrderError('FORBIDDEN', 403);
  if (scope.kind === 'branch') {
    if (requested && requested !== scope.branchId) throw new OrderError('FORBIDDEN', 403);
    return scope.branchId;
  }
  const target = requested || BRANCHES[0]?.slug;
  const match = BRANCHES.find((b) => b.slug === target);
  if (!match) throw new OrderError('INVALID', 400);
  return match.slug;
}

function parseStoredDenominations(raw: unknown): DenominationBreakdown | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return parseDenominationBreakdown(JSON.parse(raw));
  } catch {
    return null;
  }
}

function requireMatchingDenominations(
  breakdown: unknown,
  amountMinor: number,
): DenominationBreakdown | null {
  if (breakdown == null) return null;
  const parsed = parseDenominationBreakdown(breakdown);
  if (!parsed || denominationTotalMinor(parsed) !== amountMinor) {
    throw new OrderError('INVALID', 400);
  }
  return parsed;
}

function rowToShift(row: DbRow): ShiftRecord {
  const summaryRaw = typeof row.summary_json === 'string' && row.summary_json ? row.summary_json : null;
  const openedAt = String(row.opened_at);
  const summary = summaryRaw ? normalizeShiftSummary(JSON.parse(summaryRaw)) : null;
  return {
    id: String(row.id),
    branchId: String(row.branch_id) as BranchId,
    businessDate: typeof row.business_date === 'string' && row.business_date ? row.business_date : qatarBusinessDate(openedAt),
    status: String(row.status) === 'closed' ? 'closed' : 'open',
    openedAt,
    openedBy: String(row.opened_by),
    openingFloatMinor: Number(row.opening_float_minor),
    closedAt: row.closed_at == null ? null : String(row.closed_at),
    closedBy: row.closed_by == null ? null : String(row.closed_by),
    countedCashMinor: row.counted_cash_minor == null ? null : Number(row.counted_cash_minor),
    closeNote: row.close_note == null ? null : String(row.close_note),
    openingFloatDenominations: parseStoredDenominations(row.opening_float_denominations_json)
      ?? summary?.openingFloatDenominations
      ?? null,
    countedDenominations: parseStoredDenominations(row.counted_denominations_json)
      ?? summary?.countedDenominations
      ?? null,
    summary,
  };
}

function rowToDayClose(row: DbRow): BusinessDayClose {
  const summaryRaw = typeof row.summary_json === 'string' && row.summary_json ? row.summary_json : '{}';
  return {
    id: String(row.id),
    branchId: String(row.branch_id) as BranchId,
    businessDate: String(row.business_date),
    closedAt: String(row.closed_at),
    closedBy: String(row.closed_by),
    summary: normalizeDaySummary(JSON.parse(summaryRaw)),
    emailStatus: row.email_status === 'sent' || row.email_status === 'skipped' || row.email_status === 'failed'
      ? row.email_status
      : null,
    emailDetail: row.email_detail == null ? null : String(row.email_detail),
  };
}

async function loadWindowFacts(
  executor: Pick<typeof db, 'execute' | 'batch'>,
  branchId: BranchId,
  fromIso: string,
  toIso: string,
  shiftIdForMovements?: string,
): Promise<{
  orders: ShiftOrderFact[];
  tenders: ShiftTenderFact[];
  refunds: { totalMinor: number }[];
  crossShiftCashRefundMinor: number;
  cashBackRefundMinor: number;
  cashMovements: ShiftCashMovementLine[];
}> {
  const statements: SqlStatement[] = [
    {
      sql: `SELECT o.id, o.order_number, o.payment_method, o.total_minor, o.paid_at,
          (${sadadTxnSql('o.id')}) AS sadad_ref
        FROM orders o
        WHERE ${CMS_KITCHEN} AND o.branch_id=? AND ${NOT_VOIDED} AND ${VALID_ORDER}
          AND o.paid_at IS NOT NULL AND o.paid_at>=? AND o.paid_at<=?
        ORDER BY o.paid_at ASC, o.id ASC`,
      args: [branchId, fromIso, toIso],
    },
    {
      sql: `SELECT o.total_minor FROM orders o
        WHERE ${CMS_KITCHEN} AND o.branch_id=? AND o.paid_at IS NOT NULL AND o.status<>'refunded'
          AND o.voided_at IS NOT NULL AND o.voided_at>=? AND o.voided_at<=?`,
      args: [branchId, fromIso, toIso],
    },
    {
      sql: `SELECT o.total_minor FROM orders o
        WHERE ${CMS_KITCHEN} AND o.branch_id=? AND o.paid_at IS NOT NULL AND o.status='refunded'
          AND COALESCE(o.refunded_at, o.updated_at)>=? AND COALESCE(o.refunded_at, o.updated_at)<=?`,
      args: [branchId, fromIso, toIso],
    },
    {
      sql: `SELECT a.amount_minor, o.paid_at, o.status, COALESCE(o.refunded_at, o.updated_at) AS refunded_at_eff, o.voided_at
        FROM order_adjustments a
        JOIN orders o ON o.id = a.order_id
        WHERE ${CMS_KITCHEN} AND o.branch_id=? AND a.settled_at IS NOT NULL AND a.settled_at>=? AND a.settled_at<=?`,
      args: [branchId, fromIso, toIso],
    },
    {
      sql: `SELECT
          o.id,
          COALESCE(SUM(t.amount_minor), 0) AS cash_tender_minor,
          COALESCE((
            SELECT SUM(a.amount_minor) FROM order_adjustments a
            WHERE a.order_id = o.id AND a.settled_at IS NOT NULL AND a.settled_at<?
          ), 0) AS prior_settled_cash_back_minor
        FROM orders o
        JOIN order_tenders t ON t.order_id = o.id AND t.kind='cash'
        WHERE ${CMS_KITCHEN} AND o.branch_id=? AND o.paid_at IS NOT NULL AND o.paid_at<?
          AND ((o.status='refunded' AND COALESCE(o.refunded_at, o.updated_at)>=? AND COALESCE(o.refunded_at, o.updated_at)<=?)
            OR (o.status<>'refunded' AND o.voided_at IS NOT NULL AND o.voided_at>=? AND o.voided_at<=?))
        GROUP BY o.id`,
      args: [fromIso, branchId, fromIso, fromIso, toIso, fromIso, toIso],
    },
  ];
  if (shiftIdForMovements) {
    statements.push({
      sql: `SELECT * FROM shift_cash_movements WHERE shift_id=? ORDER BY created_at ASC, id ASC`,
      args: [shiftIdForMovements],
    });
  }
  const results = await executor.batch(statements);
  const orderRows = results[0].rows;
  const voidedRows = results[1].rows;
  const refundedRows = results[2].rows;
  const cashBackRows = results[3].rows;
  const crossShiftRefundRows = results[4].rows;
  const cashMovements = shiftIdForMovements ? results[5].rows.map(rowToMovement) : [];

  const orders: ShiftOrderFact[] = orderRows.map((row) => ({
    id: String(row.id),
    orderNumber: row.order_number == null ? null : Number(row.order_number),
    paymentMethod: String(row.payment_method),
    totalMinor: Number(row.total_minor),
    paidAt: String(row.paid_at),
    sadadReference: typeof row.sadad_ref === 'string' && row.sadad_ref ? row.sadad_ref : null,
  }));

  const crossShiftCashRefundMinor = crossShiftRefundRows.reduce((sum, row) => {
    const remaining = Math.max(0, Number(row.cash_tender_minor) - Number(row.prior_settled_cash_back_minor));
    return sum + remaining;
  }, 0);

  const cashBackRefundMinor = cashBackRows.reduce((sum, row) => {
    const refundedThisShift = String(row.status) === 'refunded'
      && typeof row.refunded_at_eff === 'string' && row.refunded_at_eff >= fromIso && row.refunded_at_eff <= toIso;
    const voidedThisShift = String(row.status) !== 'refunded'
      && typeof row.voided_at === 'string' && row.voided_at >= fromIso && row.voided_at <= toIso;
    // Skip cash-back on orders refunded/voided in this same shift: net drawer cash is
    // already handled by crossShiftCashRefundMinor (paid earlier) or excluded from orderRows (paid this shift).
    if (refundedThisShift || voidedThisShift) return sum;
    return sum + Number(row.amount_minor);
  }, 0);

  const refunds = [
    ...voidedRows.map((row) => ({ totalMinor: Number(row.total_minor) })),
    ...refundedRows.map((row) => ({ totalMinor: Number(row.total_minor) })),
    ...cashBackRows.map((row) => ({ totalMinor: Number(row.amount_minor) })),
  ];

  if (orders.length === 0) return { orders, tenders: [], refunds, crossShiftCashRefundMinor, cashBackRefundMinor, cashMovements };

  const tenderRows = (await executor.execute({
    sql: `SELECT order_id, kind, amount_minor FROM order_tenders
      WHERE order_id IN (${orders.map(() => '?').join(',')})`,
    args: orders.map((o) => o.id),
  })).rows;

  const tenders: ShiftTenderFact[] = tenderRows.map((row) => ({
    orderId: String(row.order_id),
    kind: String(row.kind) === 'card' ? 'card' : 'cash',
    amountMinor: Number(row.amount_minor),
  }));

  return { orders, tenders, refunds, crossShiftCashRefundMinor, cashBackRefundMinor, cashMovements };
}

function rowToMovement(row: DbRow): ShiftCashMovementLine {
  const kind = String(row.kind);
  return {
    id: String(row.id),
    kind: kind === 'pay_out' || kind === 'safe_drop' ? kind : 'pay_in',
    amountMinor: Number(row.amount_minor),
    reason: String(row.reason),
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    voidedAt: row.voided_at == null ? null : String(row.voided_at),
    voidedBy: row.voided_by == null ? null : String(row.voided_by),
  };
}

export type OpenOrderRow = {
  id: string;
  orderNumber: number | null;
  status: string;
  surface: string;
  paymentMethod: string;
  totalMinor: number;
  unpaid: boolean;
};

export type OpenOrdersResult = {
  orders: OpenOrderRow[];
  openTotal: number;
  unpaidTotal: number;
  unpaidAmountMinor: number;
};

export type TodayShiftRow = {
  id: string;
  openedBy: string;
  openedAt: string;
  closedAt: string | null;
  closedBy: string | null;
  status: 'open' | 'closed';
  countedCashMinor: number | null;
  overShortMinor: number | null;
  cardOverShortMinor: number | null;
  varianceAlertMinor: number | null;
  overThreshold: boolean;
};

/** Live board orders that are not finished. Used before close; never blocks. */
export async function listOpenOrdersForBranch(
  executor: Pick<typeof db, 'execute'>,
  branchId: BranchId,
): Promise<OpenOrdersResult> {
  const rows = (await executor.execute({
    sql: `SELECT id, order_number, status, COALESCE(order_surface, 'pickup') AS surface, payment_method, total_minor, paid_at
      FROM orders
      WHERE ${CMS_KITCHEN} AND branch_id=? AND ${NOT_VOIDED} AND ${statusInSql(activeStatuses)}
      ORDER BY created_at ASC, id ASC`,
    args: [branchId],
  })).rows;
  const orders: OpenOrderRow[] = rows.map((row) => ({
    id: String(row.id),
    orderNumber: row.order_number == null ? null : Number(row.order_number),
    status: String(row.status),
    surface: String(row.surface),
    paymentMethod: String(row.payment_method),
    totalMinor: Number(row.total_minor),
    unpaid: row.paid_at == null,
  }));
  const unpaid = orders.filter((order) => order.unpaid);
  return {
    orders,
    openTotal: orders.length,
    unpaidTotal: unpaid.length,
    unpaidAmountMinor: unpaid.reduce((sum, order) => sum + order.totalMinor, 0),
  };
}

export async function getOpenOrders(scope: BranchScope, branchId?: string): Promise<OpenOrdersResult> {
  await initOrders();
  return listOpenOrdersForBranch(db, resolveBranchId(scope, branchId));
}

/** Admin-only: today's shifts with frozen close figures only. Open shifts never expose expected cash. */
export async function listTodayShifts(
  role: Role,
  scope: BranchScope,
  branchId?: string,
  now = new Date(),
): Promise<TodayShiftRow[]> {
  if (role !== 'admin') throw new OrderError('FORBIDDEN', 403);
  await initOrders();
  const branch = resolveBranchId(scope, branchId);
  const businessDate = qatarBusinessDate(now);
  const rows = (await db.execute({
    sql: `SELECT id, opened_by, opened_at, closed_at, closed_by, status, counted_cash_minor, summary_json
      FROM cashier_shifts WHERE branch_id=? AND business_date=?
      ORDER BY opened_at ASC, id ASC`,
    args: [branch, businessDate],
  })).rows;
  return rows.map((row) => {
    const closed = String(row.status) === 'closed';
    const summary = closed && typeof row.summary_json === 'string' && row.summary_json
      ? normalizeShiftSummary(JSON.parse(row.summary_json))
      : null;
    return {
      id: String(row.id),
      openedBy: String(row.opened_by),
      openedAt: String(row.opened_at),
      closedAt: row.closed_at == null ? null : String(row.closed_at),
      closedBy: row.closed_by == null ? null : String(row.closed_by),
      status: closed ? 'closed' : 'open',
      countedCashMinor: closed && row.counted_cash_minor != null ? Number(row.counted_cash_minor) : null,
      overShortMinor: summary?.overShortMinor ?? null,
      cardOverShortMinor: summary?.cardOverShortMinor ?? null,
      varianceAlertMinor: summary?.varianceAlertMinor ?? null,
      overThreshold: summary
        ? exceedsVarianceAlert(summary.overShortMinor, summary.cardOverShortMinor, summary.varianceAlertMinor)
        : false,
    };
  });
}

async function loadShiftCashMovements(
  executor: Pick<typeof db, 'execute'>,
  shiftId: string,
): Promise<ShiftCashMovementLine[]> {
  const rows = (await executor.execute({
    sql: `SELECT * FROM shift_cash_movements WHERE shift_id=? ORDER BY created_at ASC, id ASC`,
    args: [shiftId],
  })).rows;
  return rows.map(rowToMovement);
}

export async function getShiftState(
  scope: BranchScope,
  branchId?: string,
  now = new Date(),
): Promise<ShiftState> {
  await initOrders();
  const branch = resolveBranchId(scope, branchId);
  const businessDate = qatarBusinessDate(now);

  const [openRes, dayClosedRes, lastClosedRes] = await db.batch([
    {
      sql: `SELECT * FROM cashier_shifts WHERE branch_id=? AND status='open' LIMIT 1`,
      args: [branch],
    },
    {
      sql: `SELECT id, business_date, closed_at, closed_by
        FROM business_day_closes WHERE branch_id=? AND business_date=? LIMIT 1`,
      args: [branch, businessDate],
    },
    {
      sql: `SELECT counted_cash_minor FROM cashier_shifts WHERE branch_id=? AND status='closed' ORDER BY closed_at DESC, id DESC LIMIT 1`,
      args: [branch],
    },
  ], 'read');

  const openShift = openRes.rows[0] ? rowToShift(openRes.rows[0]) : null;
  const closedRow = dayClosedRes.rows[0];
  const dayClosed: DayClosedInfo | null = closedRow
    ? {
        id: String(closedRow.id),
        businessDate: String(closedRow.business_date || businessDate),
        closedAt: String(closedRow.closed_at),
        closedBy: String(closedRow.closed_by),
      }
    : null;
  const previousClosingCashMinor = lastClosedRes.rows[0]?.counted_cash_minor != null
    ? Number(lastClosedRes.rows[0].counted_cash_minor)
    : null;

  return { branchId: branch, businessDate, openShift, dayClosed, previousClosingCashMinor };
}

export async function openShift(
  scope: BranchScope,
  input: { branchId: string; openingFloatMinor: number; openingFloatDenominations?: unknown },
  ctx: AuditContext,
  now = new Date(),
): Promise<ShiftRecord> {
  await initOrders();
  const branch = resolveBranchId(scope, input.branchId);
  if (!Number.isSafeInteger(input.openingFloatMinor) || input.openingFloatMinor < 0) {
    throw new OrderError('INVALID', 400);
  }
  const openingFloatDenominations = requireMatchingDenominations(
    input.openingFloatDenominations,
    input.openingFloatMinor,
  );
  const id = `SH-${randomUUID()}`;
  const at = now.toISOString();
  const businessDate = qatarBusinessDate(now);
  const actor = ctx.actor ?? 'staff';

  try {
    await withWriteTransaction(async (tx) => {
      const existingOpen = await tx.execute({
        sql: `SELECT id FROM cashier_shifts WHERE branch_id=? AND status='open' LIMIT 1`,
        args: [branch],
      });
      if (existingOpen.rows[0]) throw new OrderError('SHIFT_ALREADY_OPEN', 409);

      const dayClosed = await tx.execute({
        sql: `SELECT id FROM business_day_closes WHERE branch_id=? AND business_date=? LIMIT 1`,
        args: [branch, businessDate],
      });
      if (dayClosed.rows[0]) throw new OrderError('DAY_ALREADY_CLOSED', 409);

      await tx.batch([
        {
          sql: `INSERT INTO cashier_shifts (id, branch_id, business_date, status, opened_at, opened_by, opening_float_minor, opening_float_denominations_json)
            VALUES (?, ?, ?, 'open', ?, ?, ?, ?)`,
          args: [id, branch, businessDate, at, actor, input.openingFloatMinor, openingFloatDenominations ? JSON.stringify(openingFloatDenominations) : null],
        },
        afterChange(auditInsert(ctx, {
          action: 'shift.opened',
          entityType: 'shift',
          entityId: id,
          label: branch,
          diff: {
            branchId: branch,
            businessDate,
            openingFloatMinor: input.openingFloatMinor,
            ...(openingFloatDenominations ? { openingFloatDenominations } : {}),
          },
        })),
      ]);
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/unique/i.test(message)) {
      if (message.includes('business_date') || message.includes('business_day_closes')) {
        throw new OrderError('DAY_ALREADY_CLOSED', 409);
      }
      throw new OrderError('SHIFT_ALREADY_OPEN', 409);
    }
    throw error;
  }

  return {
    id,
    branchId: branch,
    businessDate,
    status: 'open',
    openedAt: at,
    openedBy: actor,
    openingFloatMinor: input.openingFloatMinor,
    closedAt: null,
    closedBy: null,
    countedCashMinor: null,
    closeNote: null,
    openingFloatDenominations,
    countedDenominations: null,
    summary: null,
  };
}

export async function closeShift(
  scope: BranchScope,
  shiftId: string,
  input: {
    countedCashMinor: number;
    countedDenominations?: unknown;
    countedCardMinor?: number;
    note?: string;
  },
  ctx: AuditContext,
  now = new Date(),
): Promise<ShiftRecord> {
  await initOrders();
  if (!Number.isSafeInteger(input.countedCashMinor) || input.countedCashMinor < 0) {
    throw new OrderError('INVALID', 400);
  }
  if (input.countedCardMinor != null && (!Number.isSafeInteger(input.countedCardMinor) || input.countedCardMinor < 0)) {
    throw new OrderError('INVALID', 400);
  }
  const countedDenominations = requireMatchingDenominations(input.countedDenominations, input.countedCashMinor);
  const branch = branchClause(scope);
  return withWriteTransaction(async (tx) => {
    const row = (await tx.execute({
      sql: `SELECT * FROM cashier_shifts WHERE id=? AND ${branch.sql}`,
      args: [shiftId, ...branch.args],
    })).rows[0];
    if (!row) throw new OrderError('NOT_FOUND', 404);
    const shift = rowToShift(row);
    if (shift.status !== 'open') throw new OrderError('SHIFT_ALREADY_CLOSED', 409);

    const closedAt = now.toISOString();
    const closedBy = ctx.actor ?? 'staff';
    const note = input.note?.trim() ? input.note.trim() : null;

    const facts = await loadWindowFacts(tx, shift.branchId, shift.openedAt, closedAt, shiftId);
    const cashMovements = facts.cashMovements;
    const settings = await loadPosShiftSettings(tx);
    const summary = computeShiftSummary({
      openingFloatMinor: shift.openingFloatMinor,
      countedCashMinor: input.countedCashMinor,
      countedCardMinor: input.countedCardMinor ?? null,
      countedDenominations,
      openingFloatDenominations: shift.openingFloatDenominations,
      orders: facts.orders,
      tenders: facts.tenders,
      refunds: facts.refunds,
      crossShiftCashRefundMinor: facts.crossShiftCashRefundMinor,
      cashBackRefundMinor: facts.cashBackRefundMinor,
      cashMovements,
      varianceAlertMinor: settings.varianceAlertMinor,
    });

    const result = await tx.batch([
      {
        sql: `UPDATE cashier_shifts
          SET status='closed', closed_at=?, closed_by=?, counted_cash_minor=?, close_note=?, summary_json=?, counted_denominations_json=?
          WHERE id=? AND status='open'`,
        args: [closedAt, closedBy, input.countedCashMinor, note, JSON.stringify(summary), countedDenominations ? JSON.stringify(countedDenominations) : null, shiftId],
      },
      afterChange(auditInsert(ctx, {
        action: 'shift.closed',
        entityType: 'shift',
        entityId: shiftId,
        label: shift.branchId,
        diff: {
          branchId: shift.branchId,
          orderCount: summary.orderCount,
          cashMinor: summary.cashMinor,
          cardMinor: summary.cardMinor,
          sadadMinor: summary.sadadMinor,
          expectedCashMinor: summary.expectedCashMinor,
          countedCashMinor: input.countedCashMinor,
          overShortMinor: summary.overShortMinor,
          refundCount: summary.refundCount,
          refundMinor: summary.refundMinor,
        },
      })),
    ]);
    if (result[0].rowsAffected !== 1) throw new OrderError('SHIFT_ALREADY_CLOSED', 409);

    return {
      ...shift,
      status: 'closed',
      closedAt,
      closedBy,
      countedCashMinor: input.countedCashMinor,
      closeNote: note,
      countedDenominations,
      summary,
    };
  });
}

export async function closeBusinessDay(
  scope: BranchScope,
  input: { branchId: string },
  ctx: AuditContext,
  role: Role,
  now = new Date(),
): Promise<BusinessDayClose> {
  if (role !== 'admin') throw new OrderError('FORBIDDEN', 403);
  await initOrders();
  const branch = resolveBranchId(scope, input.branchId);
  const businessDate = qatarBusinessDate(now);
  const closedAt = now.toISOString();
  const closedBy = ctx.actor ?? 'staff';
  const id = `BD-${randomUUID()}`;

  return withWriteTransaction(async (tx) => {
    const open = await tx.execute({
      sql: `SELECT id FROM cashier_shifts WHERE branch_id=? AND status='open' LIMIT 1`,
      args: [branch],
    });
    if (open.rows[0]) throw new OrderError('DAY_HAS_OPEN_SHIFT', 409);

    const already = await tx.execute({
      sql: `SELECT id FROM business_day_closes WHERE branch_id=? AND business_date=? LIMIT 1`,
      args: [branch, businessDate],
    });
    if (already.rows[0]) throw new OrderError('DAY_ALREADY_CLOSED', 409);

    const shiftRows = (await tx.execute({
      sql: `SELECT * FROM cashier_shifts
        WHERE branch_id=? AND business_date=? AND status='closed'
        ORDER BY opened_at ASC, id ASC`,
      args: [branch, businessDate],
    })).rows;
    if (shiftRows.length === 0) throw new OrderError('DAY_NO_SHIFTS', 409);

    const shifts = shiftRows.map(rowToShift);
    for (const shift of shifts) {
      if (!shift.summary) throw new OrderError('INVALID', 409);
    }
    const summary = computeDaySummary(
      shifts.map((shift) => ({
        id: shift.id,
        openedBy: shift.openedBy,
        closedBy: shift.closedBy,
        openedAt: shift.openedAt,
        closedAt: shift.closedAt,
        openingFloatMinor: shift.openingFloatMinor,
        countedCashMinor: shift.countedCashMinor,
        summary: shift.summary!,
      })),
    );
    const settings = await loadPosShiftSettings(tx);
    summary.varianceAlertMinor = settings.varianceAlertMinor;
    const openOrders = await listOpenOrdersForBranch(tx, branch);
    summary.openOrderCount = openOrders.openTotal;
    summary.unpaidOrderCount = openOrders.unpaidTotal;

    try {
      await tx.batch([
        {
          sql: `INSERT INTO business_day_closes (id, branch_id, business_date, closed_at, closed_by, summary_json)
            VALUES (?, ?, ?, ?, ?, ?)`,
          args: [id, branch, businessDate, closedAt, closedBy, JSON.stringify(summary)],
        },
        afterChange(auditInsert(ctx, {
          action: 'business_day.closed',
          entityType: 'business_day',
          entityId: id,
          label: branch,
          diff: {
            branchId: branch,
            businessDate,
            shiftCount: summary.shiftCount,
            totalSalesMinor: summary.totalSalesMinor,
            openOrderCount: summary.openOrderCount,
            unpaidOrderCount: summary.unpaidOrderCount,
          },
        })),
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (/unique/i.test(message)) throw new OrderError('DAY_ALREADY_CLOSED', 409);
      throw error;
    }

    return {
      id,
      branchId: branch,
      businessDate,
      closedAt,
      closedBy,
      summary,
      emailStatus: null,
      emailDetail: null,
    };
  }).then(async (closed) => {
    let status: DayEmailStatus = 'skipped';
    let detail = 'Email is not configured';
    try {
      const outcome = await sendOwnerDayCloseEmail(closed);
      status = outcome.status;
      detail = outcome.detail;
    } catch (error) {
      status = 'failed';
      detail = error instanceof Error ? error.message.slice(0, 200) : 'Send failed';
    }
    try {
      await db.batch([
        {
          sql: `UPDATE business_day_closes SET email_status=?, email_detail=? WHERE id=?`,
          args: [status, detail, closed.id],
        },
        auditInsert(ctx, {
          action: 'business_day.email',
          entityType: 'business_day',
          entityId: closed.id,
          label: closed.branchId,
          diff: { emailStatus: status },
        }),
      ]);
    } catch {
      // Close Day already committed. Email bookkeeping must not undo it.
    }
    return { ...closed, emailStatus: status, emailDetail: detail };
  });
}

/** Admin-only: list closed shifts (newest first). Staff cannot view shift history. */
export async function listClosedShifts(
  role: Role,
  branchId?: BranchId,
  limit = 30,
): Promise<ShiftRecord[]> {
  if (role !== 'admin') throw new OrderError('FORBIDDEN', 403);
  await initOrders();
  const sql = branchId
    ? `SELECT * FROM cashier_shifts WHERE status='closed' AND branch_id=? ORDER BY closed_at DESC, id DESC LIMIT ?`
    : `SELECT * FROM cashier_shifts WHERE status='closed' ORDER BY closed_at DESC, id DESC LIMIT ?`;
  const args = branchId ? [branchId, limit] : [limit];
  const rows = (await db.execute({ sql, args })).rows;
  return rows.map(rowToShift);
}

/** Admin-only: read one closed shift report by ID. Staff get 403. */
export async function getClosedShift(role: Role, shiftId: string): Promise<ShiftRecord> {
  if (role !== 'admin') throw new OrderError('FORBIDDEN', 403);
  await initOrders();
  const row = (await db.execute({
    sql: `SELECT * FROM cashier_shifts WHERE id=? AND status='closed'`,
    args: [shiftId],
  })).rows[0];
  if (!row) throw new OrderError('NOT_FOUND', 404);
  return rowToShift(row);
}

const CASH_MOVEMENT_KINDS = new Set<ShiftCashMovementKind>(['pay_in', 'pay_out', 'safe_drop']);

async function loadShiftInScope(
  executor: Pick<typeof db, 'execute'>,
  scope: BranchScope,
  shiftId: string,
): Promise<ShiftRecord> {
  const branch = branchClause(scope);
  const row = (await executor.execute({
    sql: `SELECT * FROM cashier_shifts WHERE id=? AND ${branch.sql}`,
    args: [shiftId, ...branch.args],
  })).rows[0];
  if (!row) throw new OrderError('NOT_FOUND', 404);
  return rowToShift(row);
}

/** List cash movements for a shift on the caller's branch. Never includes expected cash. */
export async function listCashMovements(scope: BranchScope, shiftId: string): Promise<ShiftCashMovementLine[]> {
  await initOrders();
  await loadShiftInScope(db, scope, shiftId);
  return loadShiftCashMovements(db, shiftId);
}

export type CashMovementAuth = {
  role: Role;
  approvalToken?: string;
  approvalActor?: string;
};

export async function recordCashMovement(
  scope: BranchScope,
  shiftId: string,
  input: { kind: string; amountMinor: number; reason: string },
  ctx: AuditContext,
  auth: CashMovementAuth,
  now = new Date(),
): Promise<ShiftCashMovementLine> {
  await initOrders();
  if (!CASH_MOVEMENT_KINDS.has(input.kind as ShiftCashMovementKind)) throw new OrderError('INVALID', 400);
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) throw new OrderError('INVALID', 400);
  const reason = input.reason.trim();
  if (reason.length < 1 || reason.length > 200) throw new OrderError('INVALID', 400);
  const kind = input.kind as ShiftCashMovementKind;

  const id = `CM-${randomUUID()}`;
  const at = now.toISOString();
  const actor = ctx.actor ?? 'staff';
  const needsApproval = auth.role !== 'admin' && (kind === 'pay_out' || kind === 'safe_drop');

  return withWriteTransaction(async (tx) => {
    const shift = await loadShiftInScope(tx, scope, shiftId);
    if (shift.status !== 'open') throw new OrderError('SHIFT_ALREADY_CLOSED', 409);
    const approvalId = needsApproval
      ? await assertSupervisorApprovalOn(tx, {
        token: auth.approvalToken,
        action: 'cash_movement',
        branchId: shift.branchId,
        actor: auth.approvalActor ?? ctx.actor ?? '',
        now: now.getTime(),
      })
      : null;
    await tx.batch([
      {
        sql: `INSERT INTO shift_cash_movements (id, shift_id, branch_id, kind, amount_minor, reason, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [id, shiftId, shift.branchId, kind, input.amountMinor, reason, actor, at],
      },
      afterChange(auditInsert(ctx, {
        action: 'shift.cash_movement_recorded',
        entityType: 'shift',
        entityId: shiftId,
        label: shift.branchId,
        diff: { movementId: id, kind, amountMinor: input.amountMinor, reason },
      })),
    ]);
    if (approvalId) await markSupervisorApprovalUsedOn(tx, approvalId, now.getTime());
    return {
      id,
      kind,
      amountMinor: input.amountMinor,
      reason,
      createdBy: actor,
      createdAt: at,
      voidedAt: null,
      voidedBy: null,
    };
  });
}

export async function voidCashMovement(
  scope: BranchScope,
  shiftId: string,
  movementId: string,
  input: { reason: string },
  ctx: AuditContext,
  auth: CashMovementAuth,
  now = new Date(),
): Promise<ShiftCashMovementLine> {
  await initOrders();
  const reason = input.reason.trim();
  if (reason.length < 1 || reason.length > 200) throw new OrderError('INVALID', 400);

  const needsApproval = auth.role !== 'admin';

  return withWriteTransaction(async (tx) => {
    const shift = await loadShiftInScope(tx, scope, shiftId);
    if (shift.status !== 'open') throw new OrderError('SHIFT_ALREADY_CLOSED', 409);
    const row = (await tx.execute({
      sql: `SELECT * FROM shift_cash_movements WHERE id=? AND shift_id=?`,
      args: [movementId, shiftId],
    })).rows[0];
    if (!row) throw new OrderError('NOT_FOUND', 404);
    if (row.voided_at) throw new OrderError('INVALID', 409);
    const approvalId = needsApproval
      ? await assertSupervisorApprovalOn(tx, {
        token: auth.approvalToken,
        action: 'cash_movement',
        branchId: shift.branchId,
        actor: auth.approvalActor ?? ctx.actor ?? '',
        now: now.getTime(),
      })
      : null;
    const voidedAt = now.toISOString();
    const voidedBy = ctx.actor ?? 'staff';
    const result = await tx.batch([
      {
        sql: `UPDATE shift_cash_movements SET voided_at=?, voided_by=? WHERE id=? AND shift_id=? AND voided_at IS NULL`,
        args: [voidedAt, voidedBy, movementId, shiftId],
      },
      afterChange(auditInsert(ctx, {
        action: 'shift.cash_movement_voided',
        entityType: 'shift',
        entityId: shiftId,
        label: shift.branchId,
        diff: { movementId, kind: String(row.kind), amountMinor: Number(row.amount_minor), reason },
      })),
    ]);
    if (result[0].rowsAffected !== 1) throw new OrderError('INVALID', 409);
    if (approvalId) await markSupervisorApprovalUsedOn(tx, approvalId, now.getTime());
    return { ...rowToMovement(row), voidedAt, voidedBy };
  });
}

export type XReport = {
  branchId: BranchId;
  businessDate: string;
  generatedAt: string;
  liveShift: ShiftRecord | null;
  priorOpenShift: ShiftRecord | null;
  closedShifts: ShiftRecord[];
  daySummary: DaySummary;
};

/** Admin-only mid-shift snapshot. Read-only: never writes or changes shift status. */
export async function getXReport(
  role: Role,
  scope: BranchScope,
  branchId?: string,
  now = new Date(),
): Promise<XReport> {
  if (role !== 'admin') throw new OrderError('FORBIDDEN', 403);
  await initOrders();
  const branch = resolveBranchId(scope, branchId);
  const businessDate = qatarBusinessDate(now);
  const generatedAt = now.toISOString();

  const [closedRes, settingsRes, openRes, priorOpenRes] = await db.batch([
    {
      sql: `SELECT * FROM cashier_shifts
        WHERE branch_id=? AND business_date=? AND status='closed'
        ORDER BY opened_at ASC, id ASC`,
      args: [branch, businessDate],
    },
    { sql: POS_SHIFT_SETTINGS_SQL },
    {
      sql: `SELECT * FROM cashier_shifts WHERE branch_id=? AND business_date=? AND status='open' LIMIT 1`,
      args: [branch, businessDate],
    },
    {
      sql: `SELECT * FROM cashier_shifts WHERE branch_id=? AND business_date<>? AND status='open' ORDER BY opened_at ASC LIMIT 1`,
      args: [branch, businessDate],
    },
  ], 'read');
  const closedShifts = closedRes.rows.map(rowToShift);
  const settings = parsePosShiftSettingsRow(settingsRes.rows[0]);
  const openRow = openRes.rows[0];
  const priorOpenRow = priorOpenRes.rows[0];
  const priorOpenShift = priorOpenRow ? rowToShift(priorOpenRow) : null;

  let liveShift: ShiftRecord | null = null;
  if (openRow) {
    const open = rowToShift(openRow);
    const facts = await loadWindowFacts(db, open.branchId, open.openedAt, generatedAt, open.id);
    const cashMovements = facts.cashMovements;
    const summary = computeShiftSummary({
      openingFloatMinor: open.openingFloatMinor,
      countedCashMinor: null,
      countedCardMinor: null,
      openingFloatDenominations: open.openingFloatDenominations,
      orders: facts.orders,
      tenders: facts.tenders,
      refunds: facts.refunds,
      crossShiftCashRefundMinor: facts.crossShiftCashRefundMinor,
      cashBackRefundMinor: facts.cashBackRefundMinor,
      cashMovements,
      varianceAlertMinor: settings.varianceAlertMinor,
    });
    liveShift = { ...open, summary };
  }

  const dayShifts = [
    ...closedShifts.map((shift) => ({
      id: shift.id,
      openedBy: shift.openedBy,
      closedBy: shift.closedBy,
      openedAt: shift.openedAt,
      closedAt: shift.closedAt,
      openingFloatMinor: shift.openingFloatMinor,
      countedCashMinor: shift.countedCashMinor,
      summary: shift.summary!,
    })),
    ...(liveShift?.summary
      ? [{
          id: liveShift.id,
          openedBy: liveShift.openedBy,
          closedBy: liveShift.closedBy,
          openedAt: liveShift.openedAt,
          closedAt: liveShift.closedAt,
          openingFloatMinor: liveShift.openingFloatMinor,
          countedCashMinor: liveShift.countedCashMinor,
          summary: liveShift.summary,
        }]
      : []),
  ];

  const daySummary = computeDaySummary(dayShifts.filter((shift) => shift.summary));
  daySummary.varianceAlertMinor = settings.varianceAlertMinor;
  return {
    branchId: branch,
    businessDate,
    generatedAt,
    liveShift,
    priorOpenShift,
    closedShifts,
    daySummary,
  };
}

/** Admin-only: closed business days, newest first. */
export async function listClosedBusinessDays(
  role: Role,
  branchId?: BranchId,
  limit = 30,
): Promise<BusinessDayClose[]> {
  if (role !== 'admin') throw new OrderError('FORBIDDEN', 403);
  await initOrders();
  const sql = branchId
    ? `SELECT * FROM business_day_closes WHERE branch_id=? ORDER BY closed_at DESC, id DESC LIMIT ?`
    : `SELECT * FROM business_day_closes ORDER BY closed_at DESC, id DESC LIMIT ?`;
  const args = branchId ? [branchId, limit] : [limit];
  const rows = (await db.execute({ sql, args })).rows;
  return rows.map(rowToDayClose);
}

/** Admin-only: read one closed business-day report by ID. */
export async function getClosedBusinessDay(role: Role, dayId: string): Promise<BusinessDayClose> {
  if (role !== 'admin') throw new OrderError('FORBIDDEN', 403);
  await initOrders();
  const row = (await db.execute({
    sql: `SELECT * FROM business_day_closes WHERE id=?`,
    args: [dayId],
  })).rows[0];
  if (!row) throw new OrderError('NOT_FOUND', 404);
  return rowToDayClose(row);
}
