import type { BranchId } from '@/branches/branches';
import { OrderError } from './errors';
import type { BranchScope } from './scope';
import type { OperationsQuery } from './operations-contracts';
import { BUSINESS_DAY_CUTOFF_HOUR, qatarBusinessDate } from './shift-math';

const DAY = 86400000;

/** Calendar day in Qatar (UTC+3), as YYYY-MM-DD. */
export function qatarDate(at: Date) {
  return new Date(at.getTime() + 3 * 3600000).toISOString().slice(0, 10);
}

export function operationRange(query: OperationsQuery, now = new Date()) {
  const today = qatarDate(now);
  const midnight = Date.parse(`${today}T00:00:00+03:00`);
  let from: string;
  let to: string;
  if (query.period === 'custom') {
    from = query.from!;
    to = query.to!;
  } else if (query.period === 'yesterday') {
    from = to = qatarDate(new Date(midnight - 1));
  } else {
    to = today;
    from = qatarDate(new Date(midnight - (query.period === '7d' ? 6 : query.period === '30d' ? 29 : 0) * DAY));
  }
  const start = new Date(`${from}T00:00:00+03:00`);
  const end = new Date(Date.parse(`${to}T00:00:00+03:00`) + DAY);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start || end.getTime() - start.getTime() > 92 * DAY) {
    throw new OrderError('INVALID', 400);
  }
  return { from, to, start: start.toISOString(), end: end.toISOString(), hourly: from === to };
}

function addCalendarDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function businessDayStartIso(date: string): string {
  return new Date(`${date}T${String(BUSINESS_DAY_CUTOFF_HOUR).padStart(2, '0')}:00:00+03:00`).toISOString();
}

/** Dashboard periods use the 06:00 Qatar business day and allow any past custom range. */
export function dashboardRange(query: OperationsQuery, now = new Date()) {
  const today = qatarBusinessDate(now);
  let from: string;
  let to: string;
  if (query.period === 'custom') {
    from = query.from!;
    to = query.to!;
  } else if (query.period === 'yesterday') {
    from = to = addCalendarDays(today, -1);
  } else {
    to = today;
    from = addCalendarDays(today, query.period === '7d' ? -6 : query.period === '30d' ? -29 : 0);
  }
  const start = businessDayStartIso(from);
  const end = businessDayStartIso(addCalendarDays(to, 1));
  if (!from || !to || from > to || Date.parse(start) > now.getTime()) {
    throw new OrderError('INVALID', 400);
  }
  return { from, to, start, end, hourly: from === to };
}

/** Narrow an owner scope to one branch; branch staff keep their own scope. */
export function operationScope(scope: BranchScope, branch?: BranchId) {
  if (scope.kind === 'branch' && branch && branch !== scope.branchId) throw new OrderError('FORBIDDEN', 403);
  return scope.kind === 'all' && branch ? { kind: 'branch' as const, branchId: branch } : scope;
}
