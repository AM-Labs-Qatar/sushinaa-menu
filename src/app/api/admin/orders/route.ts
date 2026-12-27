import { auditContext } from "@/cms/audit";
import { readMenu } from "@/cms/repository";
import { orderQuery } from "@/ordering/contracts";
import { listOrders } from "@/ordering/orders";
import { orderActivityVersion } from "@/ordering/kitchen-watch";
import { createStaffOrder, staffCreateBody } from "@/ordering/staff-create";
import { widenedBranchScope } from "@/ordering/supervisor-approval";
import {
  requireStaff,
  reply,
  failure,
  jsonBody,
  OrderError,
} from "@/ordering/http";
import { rateAllowed } from "@/ordering/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const staff = await requireStaff(undefined, "orders");
    const scope = await widenedBranchScope(
      staff.role,
      staff.branchScope,
      staff.username,
      request.headers.get("x-supervisor-approval"),
    );
    const query = orderQuery.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    // Read the counter before the board queries so a write in between shows up on the next poll.
    const version = await orderActivityVersion(scope);
    if (query.version === version) return reply({ unchanged: true, version });
    return reply({
      ...(await listOrders(
        scope,
        query,
        query.mine === "1" ? staff.username : undefined,
      )),
      version,
    });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    const staff = await requireStaff(request, "orders");
    const ctx = auditContext(request, staff.username);
    if (!(await rateAllowed("staff", ctx.ip)))
      throw new OrderError("RATE_LIMIT", 429);
    const input = staffCreateBody.parse(await jsonBody(request));
    const { menu, revision } = await readMenu();
    const created = await createStaffOrder(
      input,
      menu,
      revision,
      staff.branchScope,
      ctx,
      staff.username,
    );
    return reply(created, created.reused ? 200 : 201);
  } catch (error) {
    return failure(error);
  }
}
