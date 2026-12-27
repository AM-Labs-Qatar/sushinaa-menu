import { shiftId } from "@/ordering/contracts";
import { failure, reply, requireStaff } from "@/ordering/http";
import { getClosedShift } from "@/ordering/shifts";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const staff = await requireStaff(undefined, "orders");
    const id = shiftId.parse((await params).id);
    return reply(await getClosedShift(staff.role, id));
  } catch (error) {
    return failure(error);
  }
}
