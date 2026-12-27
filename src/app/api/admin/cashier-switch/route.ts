import { z } from "zod";
import { auditContext } from "@/cms/audit";
import { switchCashier } from "@/cms/cashier-pin";
import {
  requireStaff,
  reply,
  failure,
  jsonBody,
  OrderError,
} from "@/ordering/http";
import { rateAllowed } from "@/ordering/rate-limit";
export const dynamic = "force-dynamic";
const body = z
  .object({
    username: z.string().trim().min(1).max(64),
    pin: z.string().regex(/^[0-9]{4}$/),
  })
  .strict();
export async function POST(request: Request) {
  try {
    const staff = await requireStaff(request, "orders");
    const ctx = auditContext(request, staff.username);
    if (!(await rateAllowed("staff", ctx.ip)))
      throw new OrderError("RATE_LIMIT", 429);
    const input = body.parse(await jsonBody(request));
    return reply(await switchCashier(staff, input.username, input.pin, ctx));
  } catch (error) {
    return failure(error);
  }
}
