import { auditContext } from "@/cms/audit";
import { orderId, voidOrderBody } from "@/ordering/contracts";
import { rateAllowed } from "@/ordering/rate-limit";
import { voidOrder } from "@/ordering/order-void";
import {
  requireStaff,
  reply,
  failure,
  jsonBody,
  OrderError,
} from "@/ordering/http";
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
    const raw = (await jsonBody(request)) as Record<string, unknown>;
    const { approvalToken, ...rest } = raw;
    await voidOrder(
      staff.branchScope,
      orderId.parse((await params).id),
      voidOrderBody.parse(rest),
      ctx,
      staff.role,
      typeof approvalToken === "string" ? approvalToken : undefined,
      staff.username,
    );
    return reply({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
