import type { BranchId } from '@/branches/branches';
import { db } from '@/cms/db';
import { initOrders } from './checkout/repository';
import type { OperationsQuery } from './operations-contracts';
import { dashboardRange } from './operations-calendar';
import type { BranchScope } from './scope';
import { getSalesReport, type SalesReport, type SalesReportPeriod } from './sales-report';

const cache = new Map<string, SalesReport>();

export function dashboardSalesPeriod(query: OperationsQuery, now = new Date()): SalesReportPeriod {
  const range = dashboardRange(query, now);
  return { kind: 'custom', from: range.from, to: range.to };
}

async function salesFingerprint(): Promise<string> {
  const row = (await db.execute(
    `SELECT COUNT(*) AS orders_n,
            COALESCE(SUM(total_minor), 0) AS orders_sum,
            COALESCE(MAX(updated_at), '') AS orders_at,
            COALESCE(MAX(paid_at), '') AS paid_at,
            COALESCE(MAX(voided_at), '') AS voided_at,
            COALESCE(MAX(refunded_at), '') AS refunded_at,
            (SELECT COUNT(*) FROM order_edits) AS edits_n,
            (SELECT COALESCE(MAX(created_at), '') FROM order_edits) AS edits_at,
            (SELECT COUNT(*) FROM order_tenders) AS tenders_n,
            (SELECT COALESCE(SUM(amount_minor), 0) FROM order_tenders) AS tenders_sum,
            (SELECT COUNT(*) FROM order_adjustments) AS adjustments_n,
            (SELECT COALESCE(MAX(created_at), '') FROM order_adjustments) AS adjustments_at,
            (SELECT COALESCE(MAX(settled_at), '') FROM order_adjustments) AS adjustments_settled,
            (SELECT COUNT(*) FROM audit) AS audit_n,
            (SELECT COALESCE(MAX(at), '') FROM audit) AS audit_at,
            (SELECT COUNT(*) FROM payment_events) AS events_n,
            (SELECT COALESCE(MAX(recorded_at), '') FROM payment_events) AS events_at,
            (SELECT COUNT(*) FROM cashier_shifts) AS shifts_n,
            (SELECT COALESCE(MAX(closed_at), '') FROM cashier_shifts) AS shifts_closed,
            (SELECT COUNT(*) FROM shift_cash_movements) AS cash_n,
            (SELECT COALESCE(MAX(created_at), '') FROM shift_cash_movements) AS cash_at,
            (SELECT COUNT(*) FROM coupon_redemptions) AS redemptions_n,
            (SELECT COUNT(*) FROM coupons) AS coupons_n,
            (SELECT COALESCE(MAX(revision), 0) FROM menu) AS menu_revision
     FROM orders`,
  )).rows[0];
  return [
    row?.orders_n, row?.orders_sum, row?.orders_at, row?.paid_at, row?.voided_at, row?.refunded_at,
    row?.edits_n, row?.edits_at, row?.tenders_n, row?.tenders_sum, row?.adjustments_n, row?.adjustments_at, row?.adjustments_settled,
    row?.audit_n, row?.audit_at, row?.events_n, row?.events_at, row?.shifts_n, row?.shifts_closed, row?.cash_n, row?.cash_at,
    row?.redemptions_n, row?.coupons_n, row?.menu_revision,
  ].join('|');
}

export async function cachedSalesReport(
  input: { scope: BranchScope; branch?: BranchId; period: SalesReportPeriod },
  now = new Date(),
): Promise<SalesReport> {
  await initOrders();
  const key = JSON.stringify({
    scope: input.scope,
    branch: input.branch ?? null,
    period: input.period,
    fingerprint: await salesFingerprint(),
  });
  const hit = cache.get(key);
  if (hit) return hit;
  const report = await getSalesReport(input, now);
  cache.set(key, report);
  if (cache.size > 40) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  return report;
}
