import { businessDayId } from "@/ordering/contracts";
import { failure, reply, requireStaff } from "@/ordering/http";
import { getClosedBusinessDay } from "@/ordering/shifts";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const staff = await requireStaff(undefined, "orders");
    const id = businessDayId.parse((await context.params).id);
    return reply(await getClosedBusinessDay(staff.role, id));
  } catch (error) {
    return failure(error);
  }
}
