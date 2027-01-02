import type { BranchScope } from './scope';
import { branchClause } from './scope';
import { operationScope } from './operations-calendar';
import { CMS_KITCHEN, IS_VOIDED, NOT_VOIDED } from './visibility';
import { activeStatuses, staffGroups, statusInSql, terminalStatuses, type StaffStatus } from './status';
import type { OrderQuery } from './contracts';

const DAY_MS = 86_400_000;

export const HISTORY_AT_SQL = 'history_at';
export const LIVE_SORT_SQL = 'COALESCE(paid_at, created_at)';

export type OrderListFilter = {
  selectedScope: BranchScope;
  branchSql: string;
  branchArgs: string[];
  where: string[];
  args: (string | number)[];
  dateColumn: string;
  orderBy: string;
};

/** Shared list/export predicate so both surfaces select the same orders. */
export function buildOrderListFilter(
  scope: BranchScope,
  query: OrderQuery,
  actorUsername?: string,
): OrderListFilter {
  const selectedScope = operationScope(scope, scope.kind === 'all' ? query.branch : undefined);
  const branch = branchClause(selectedScope);
  const where = [CMS_KITCHEN, branch.sql];
  if (query.view === 'voided') where.push(IS_VOIDED);
  else where.push(NOT_VOIDED);
  if (query.view === 'active') where.push(statusInSql(activeStatuses));
  if (query.view === 'history') where.push(statusInSql(terminalStatuses));
  const args: (string | number)[] = [...branch.args];
  if (query.surface === 'pickup') where.push(`(COALESCE(order_surface, 'pickup') = 'pickup')`);
  if (query.surface === 'staff') where.push(`(order_surface = 'staff')`);
  if (query.mine === '1' && actorUsername) {
    where.push('created_by=?');
    args.push(actorUsername);
  }
  if (query.unprinted) where.push('print_count=0');
  if (query.status) {
    const states: readonly string[] = query.status in staffGroups ? staffGroups[query.status as StaffStatus] : [query.status];
    where.push(`status IN (${states.map(() => '?').join(',')})`);
    args.push(...states);
  }
  const dateColumn = query.view === 'history' ? HISTORY_AT_SQL : query.view === 'voided' ? 'voided_at' : 'created_at';
  if (query.from) {
    where.push(`${dateColumn}>=?`);
    args.push(new Date(`${query.from}T00:00:00+03:00`).toISOString());
  }
  if (query.to) {
    where.push(`${dateColumn}<?`);
    args.push(new Date(Date.parse(`${query.to}T00:00:00+03:00`) + DAY_MS).toISOString());
  }
  if (query.q) {
    if (query.q.startsWith('SU-') && /^SU-[0-9a-f-]{36}$/.test(query.q)) {
      where.push('id=?');
      args.push(query.q);
    } else {
      const number = /^\d+$/.test(query.q) && Number.isSafeInteger(Number(query.q)) ? Number(query.q) : -1;
      where.push("(order_number=? OR instr(lower(COALESCE(customer_name,'')),lower(?))>0 OR instr(COALESCE(customer_phone,''),?)>0 OR instr(lower(COALESCE(car_plate,'')),lower(?))>0)");
      args.push(number, query.q, query.q, query.q);
    }
  }
  const orderBy = query.view === 'history' ? HISTORY_AT_SQL : query.view === 'voided' ? 'voided_at' : LIVE_SORT_SQL;
  return {
    selectedScope,
    branchSql: branch.sql,
    branchArgs: branch.args,
    where,
    args,
    dateColumn,
    orderBy,
  };
}

export function historyKeysetSql(orderBy: string): string {
  return `(${orderBy} < ? OR (${orderBy} = ? AND order_number < ?) OR (${orderBy} = ? AND order_number = ? AND id < ?))`;
}
