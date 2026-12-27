import { z } from "zod";
import { auditContext } from "@/cms/audit";
import { setCashierPin } from "@/cms/cashier-pin";
import { requireStaff, reply, failure, jsonBody } from "@/ordering/http";
export const dynamic = "force-dynamic";
const body = z.object({ pin: z.string().regex(/^[0-9]{4}$/) }).strict();
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const staff = await requireStaff(request, "users");
    await setCashierPin(
      staff,
      (await params).id,
      body.parse(await jsonBody(request)).pin,
      auditContext(request, staff.username),
    );
    return reply({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
