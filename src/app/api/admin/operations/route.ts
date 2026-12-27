import { requireStaff, reply, failure } from "@/ordering/http";
import { operationsQuery } from "@/ordering/operations-contracts";
import { operations, operationsCounts } from "@/ordering/operations";
import { widenedBranchScope } from "@/ordering/supervisor-approval";

export const dynamic = "force-dynamic";

/**
 * Dashboard analytics (money figures, sales series, branch sales) are admin-only.
 * Non-admin staff receive live queue counts only — no money figures ever leave
 * the server for staff.
 */
export async function GET(request: Request) {
  try {
    const staff = await requireStaff(undefined, "orders");
    const scope = await widenedBranchScope(
      staff.role,
      staff.branchScope,
      staff.username,
      request.headers.get("x-supervisor-approval"),
    );
    const query = operationsQuery.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    if (staff.role !== "admin") {
      return reply(await operationsCounts(scope, query));
    }
    return reply(await operations(scope, query));
  } catch (error) {
    return failure(error);
  }
}
