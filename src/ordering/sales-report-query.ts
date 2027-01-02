import { findBranch, type BranchId } from '@/branches/branches';
import { OrderError } from './errors';
import type { BranchScope } from './scope';
import { operationScope } from './operations-calendar';
import type { SalesReportPeriod } from './sales-report';

export type SalesReportRequest = {
  scope: BranchScope;
  branch?: BranchId;
  period: SalesReportPeriod;
};

/** Parse download/print query. Invalid or unknown branches are rejected, never defaulted. */
export function parseSalesReportRequest(scope: BranchScope, params: Record<string, string | undefined>): SalesReportRequest {
  const rawBranch = params.branch?.trim() ?? '';
  let branch: BranchId | undefined;
  if (rawBranch) {
    const found = findBranch(rawBranch);
    if (!found) throw new OrderError('INVALID', 400);
    branch = found.slug;
  }
  const selected = operationScope(scope, branch);
  if (selected.kind === 'none') throw new OrderError('FORBIDDEN', 403);

  if (params.period === 'custom' || (params.from && params.to && params.period !== 'month')) {
    if (!params.from || !params.to) throw new OrderError('INVALID', 400);
    return { scope, branch, period: { kind: 'custom', from: params.from, to: params.to } };
  }
  if (!params.month) throw new OrderError('INVALID', 400);
  return { scope, branch, period: { kind: 'month', month: params.month } };
}
