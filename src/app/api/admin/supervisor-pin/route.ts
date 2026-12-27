import { auditContext } from "@/cms/audit";
import { supervisorPinBody } from "@/ordering/contracts";
import { rateAllowed } from "@/ordering/rate-limit";
import {
  listSupervisorPins,
  setSupervisorPin,
} from "@/ordering/supervisor-approval";
import {
  requireStaff,
  reply,
  failure,
  jsonBody,
  OrderError,
} from "@/ordering/http";

export const dynamic = "force-dynamic";

// Admin-only: PINs are staff management, so this uses the 'users' permission
// (branch_staff lacks it), matching the coupons admin routes.
export async function GET() {
  try {
    await requireStaff(undefined, "users");
    return reply({ pins: await listSupervisorPins() });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    const staff = await requireStaff(request, "users");
    const ctx = auditContext(request, staff.username);
    if (!(await rateAllowed("staff", ctx.ip)))
      throw new OrderError("RATE_LIMIT", 429);
    const body = supervisorPinBody.parse(await jsonBody(request));
    await setSupervisorPin(body.branchId, body.pin, ctx);
    return reply({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
