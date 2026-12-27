import { auditContext } from "@/cms/audit";
import {
  cashMovementId,
  shiftId,
  voidCashMovementBody,
} from "@/ordering/contracts";
import {
  failure,
  jsonBody,
  OrderError,
  reply,
  requireStaff,
} from "@/ordering/http";
import { rateAllowed } from "@/ordering/rate-limit";
import { voidCashMovement } from "@/ordering/shifts";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; movementId: string }> },
) {
  try {
    const staff = await requireStaff(request, "orders");
    const ctx = auditContext(request, staff.cashier ?? staff.username);
    if (!(await rateAllowed("staff", ctx.ip)))
      throw new OrderError("RATE_LIMIT", 429);
    const parsed = await params;
    const id = shiftId.parse(parsed.id);
    const movementId = cashMovementId.parse(parsed.movementId);
    const input = voidCashMovementBody.parse(await jsonBody(request));
    const approvalToken =
      request.headers.get("x-supervisor-approval") ?? undefined;
    return reply(
      await voidCashMovement(staff.branchScope, id, movementId, input, ctx, {
        role: staff.role,
        approvalToken,
        approvalActor: staff.username,
      }),
    );
  } catch (error) {
    return failure(error);
  }
}
