import { requireStaff, reply, failure } from "@/ordering/http";
import { listCashiers } from "@/cms/cashier-pin";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const staff = await requireStaff(undefined, "orders");
    const branchId =
      staff.branchScope.kind === "branch" ? staff.branchScope.branchId : null;
    return reply({
      cashier: staff.cashier ?? staff.username,
      cashiers: await listCashiers(branchId),
    });
  } catch (error) {
    return failure(error);
  }
}
