import { auditContext } from "@/cms/audit";
import { orderId } from "@/ordering/contracts";
import { applyOrderEdit } from "@/ordering/order-edits";
import { rateAllowed } from "@/ordering/rate-limit";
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
    const ctx = auditContext(request, staff.username);
    if (!(await rateAllowed("staff", ctx.ip)))
      throw new OrderError("RATE_LIMIT", 429);
    const raw = (await jsonBody(request)) as Record<string, unknown> | null;
    const { approvalToken, ...edit } = raw ?? {};
    return reply(
      await applyOrderEdit(
        staff.branchScope,
        orderId.parse((await params).id),
        edit,
        ctx,
        staff.role,
        new Date(),
        typeof approvalToken === "string" ? approvalToken : undefined,
      ),
    );
  } catch (error) {
    return failure(error);
  }
}
