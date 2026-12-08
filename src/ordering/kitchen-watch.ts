import { db } from '@/cms/db';
import { branchClause, type BranchScope } from './scope';
import { activeStatuses, statusInSql } from './status';
import { CMS_KITCHEN, NOT_VOIDED } from './visibility';
import { initOrders } from './checkout/repository';

const activeSql = statusInSql(activeStatuses);

/**
 * Cheap kitchen activity fingerprint for the live Orders board.
 * SSE watchers poll this and push when it changes so tablets wake under a second
 * without Redis or cross-isolate pub/sub.
 */
export async function kitchenActivitySignal(scope: BranchScope): Promise<string> {
  await initOrders();
  const branch = branchClause(scope);
  const row = (await db.execute({
    sql: `SELECT COUNT(*) AS n,
        COALESCE(MAX(updated_at), '') AS updated_at,
        COALESCE(MAX(amended_at), '') AS amended_at,
        COALESCE(MAX(customer_arrived_at), '') AS arrived_at,
        COALESCE(MAX(COALESCE(paid_at, created_at)), '') AS sort_at
      FROM orders
      WHERE ${CMS_KITCHEN} AND ${branch.sql} AND ${NOT_VOIDED} AND ${activeSql}`,
    args: branch.args,
  })).rows[0];
  return [
    String(row?.n ?? 0),
    String(row?.updated_at ?? ''),
    String(row?.amended_at ?? ''),
    String(row?.arrived_at ?? ''),
    String(row?.sort_at ?? ''),
  ].join('|');
}

export const KITCHEN_WATCH_MS = 250;
export const KITCHEN_SSE_HEARTBEAT_MS = 15_000;
/** Close before common serverless maxDuration so EventSource can reconnect cleanly. */
export const KITCHEN_SSE_MAX_MS = 55_000;
