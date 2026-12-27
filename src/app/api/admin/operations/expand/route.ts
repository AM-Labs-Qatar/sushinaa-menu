import { requireStaff, reply, failure, OrderError } from "@/ordering/http";
import { expandViews, operationsQuery } from "@/ordering/operations-contracts";
import {
  operationsExpand,
  operationsLedgerCsv,
} from "@/ordering/operations-expand";
import { widenedBranchScope } from "@/ordering/supervisor-approval";
import { z } from "zod";

export const dynamic = "force-dynamic";

const expandView = z.enum(expandViews);

/** Expanded dashboard figures stay admin-only, matching the main operations payload. */
export async function GET(request: Request) {
  try {
    const staff = await requireStaff(undefined, "orders");
    if (staff.role !== "admin") throw new OrderError("FORBIDDEN", 403);
    const scope = await widenedBranchScope(
      staff.role,
      staff.branchScope,
      staff.username,
      request.headers.get("x-supervisor-approval"),
    );
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const view = expandView.parse(params.view);
    const query = operationsQuery.parse({
      branch: params.branch,
      period: params.period,
      from: params.from,
      to: params.to,
    });
    if (params.format === "csv") {
      if (view !== "ledger") throw new OrderError("INVALID", 400);
      const exported = await operationsLedgerCsv(scope, query);
      return new Response(exported.csv, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="sushinaa-ledger-${exported.range.from}-${exported.range.to}.csv"`,
          "Cache-Control": "no-store",
        },
      });
    }
    return reply(await operationsExpand(scope, query, view));
  } catch (error) {
    return failure(error);
  }
}
