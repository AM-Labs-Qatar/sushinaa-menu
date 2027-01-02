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
            (SELECT COALESCE(MAX(created_at), '') FROM order_adjustments) AS adjustments_at
     FROM orders`,
  )).rows[0];
  return [
    row?.orders_n, row?.orders_sum, row?.orders_at, row?.paid_at, row?.voided_at, row?.refunded_at,
    row?.edits_n, row?.edits_at, row?.tenders_n, row?.tenders_sum, row?.adjustments_n, row?.adjustments_at,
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
