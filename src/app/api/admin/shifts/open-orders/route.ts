import { shiftsQuery } from "@/ordering/contracts";
import { failure, reply, requireStaff } from "@/ordering/http";
import { getOpenOrders } from "@/ordering/shifts";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const staff = await requireStaff(undefined, "orders");
    const query = shiftsQuery.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return reply(await getOpenOrders(staff.branchScope, query.branch));
  } catch (error) {
    return failure(error);
  }
}
