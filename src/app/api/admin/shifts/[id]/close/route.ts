import { auditContext } from "@/cms/audit";
import { closeShiftBody, shiftId } from "@/ordering/contracts";
import {
  failure,
  jsonBody,
  OrderError,
  reply,
  requireStaff,
} from "@/ordering/http";
import { rateAllowed } from "@/ordering/rate-limit";
import { closeShift } from "@/ordering/shifts";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const staff = await requireStaff(request, "orders");
    const ctx = auditContext(request, staff.cashier ?? staff.username);
    if (!(await rateAllowed("staff", ctx.ip)))
      throw new OrderError("RATE_LIMIT", 429);
    const id = shiftId.parse((await params).id);
    const input = closeShiftBody.parse(await jsonBody(request));
    return reply(await closeShift(staff.branchScope, id, input, ctx));
  } catch (error) {
    return failure(error);
  }
}
