import { auditContext } from "@/cms/audit";
import { verifySupervisorPinBody } from "@/ordering/contracts";
import { rateAllowed } from "@/ordering/rate-limit";
import { verifySupervisorPin } from "@/ordering/supervisor-approval";
import {
  requireStaff,
  reply,
  failure,
  jsonBody,
  OrderError,
} from "@/ordering/http";

export const dynamic = "force-dynamic";

// Branch staff only: admins never need an approval token, they are the
// supervisor. Staff can only verify their own branch's PIN.
export async function POST(request: Request) {
  try {
    const staff = await requireStaff(request, "orders");
    if (staff.role !== "branch_staff") throw new OrderError("FORBIDDEN", 403);
    const ctx = auditContext(request, staff.username);
    if (!(await rateAllowed("staff", ctx.ip)))
      throw new OrderError("RATE_LIMIT", 429);
    const body = verifySupervisorPinBody.parse(await jsonBody(request));
    if (
      staff.branchScope.kind !== "branch" ||
      staff.branchScope.branchId !== body.branchId
    ) {
      throw new OrderError("FORBIDDEN", 403);
    }
    return reply(await verifySupervisorPin({ ...body, ctx, ip: ctx.ip }));
  } catch (error) {
    return failure(error);
  }
}
