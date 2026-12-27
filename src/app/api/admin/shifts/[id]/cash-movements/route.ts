import { auditContext } from "@/cms/audit";
import { cashMovementBody, shiftId } from "@/ordering/contracts";
import {
  failure,
  jsonBody,
  OrderError,
  reply,
  requireStaff,
} from "@/ordering/http";
import { rateAllowed } from "@/ordering/rate-limit";
import { listCashMovements, recordCashMovement } from "@/ordering/shifts";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const staff = await requireStaff(undefined, "orders");
    const id = shiftId.parse((await params).id);
    return reply({ movements: await listCashMovements(staff.branchScope, id) });
  } catch (error) {
    return failure(error);
  }
}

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
    const input = cashMovementBody.parse(await jsonBody(request));
    const approvalToken =
      request.headers.get("x-supervisor-approval") ?? undefined;
    return reply(
      await recordCashMovement(staff.branchScope, id, input, ctx, {
        role: staff.role,
        approvalToken,
        approvalActor: staff.username,
      }),
      201,
    );
  } catch (error) {
    return failure(error);
  }
}
