import { z } from "zod";
import { auditContext } from "@/cms/audit";
import { currentStaff, setSessionBranch } from "@/cms/auth";
import { branchId } from "@/ordering/contracts";
import {
  OrderError,
  reply,
  failure,
  jsonBody,
  writeAccess,
} from "@/ordering/http";

export const dynamic = "force-dynamic";

const body = z.object({ branchId }).strict();

export async function POST(request: Request) {
  try {
    writeAccess(request);
    const staff = await currentStaff();
    if (!staff) throw new OrderError("UNAUTHENTICATED", 401);
    const input = body.parse(await jsonBody(request));
    return reply(
      await setSessionBranch(input.branchId, {
        principal: staff,
        audit: auditContext(request, staff.username),
      }),
    );
  } catch (error) {
    return failure(error);
  }
}
