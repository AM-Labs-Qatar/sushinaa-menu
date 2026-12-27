import { orderId } from "@/ordering/contracts";
import { detailOrder } from "@/ordering/orders";
import { widenedBranchScope } from "@/ordering/supervisor-approval";
import { requireStaff, reply, failure } from "@/ordering/http";
export const dynamic = "force-dynamic";
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const staff = await requireStaff(undefined, "orders");
    const scope = await widenedBranchScope(
      staff.role,
      staff.branchScope,
      staff.username,
      request.headers.get("x-supervisor-approval"),
    );
    return reply(await detailOrder(scope, orderId.parse((await params).id)));
  } catch (error) {
    return failure(error);
  }
}
