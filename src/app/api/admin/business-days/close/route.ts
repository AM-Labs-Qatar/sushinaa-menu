import { auditContext } from "@/cms/audit";
import { closeBusinessDayBody } from "@/ordering/contracts";
import {
  failure,
  jsonBody,
  OrderError,
  reply,
  requireStaff,
} from "@/ordering/http";
import { rateAllowed } from "@/ordering/rate-limit";
import { closeBusinessDay } from "@/ordering/shifts";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const staff = await requireStaff(request, "orders");
    const ctx = auditContext(request, staff.cashier ?? staff.username);
    if (!(await rateAllowed("staff", ctx.ip)))
      throw new OrderError("RATE_LIMIT", 429);
    const input = closeBusinessDayBody.parse(await jsonBody(request));
    return reply(
      await closeBusinessDay(staff.branchScope, input, ctx, staff.role),
    );
  } catch (error) {
    return failure(error);
  }
}
