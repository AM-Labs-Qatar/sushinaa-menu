import { z } from "zod";
import { auditContext } from "@/cms/audit";
import { createStaff, listStaff } from "@/cms/staff";
import { branchId } from "@/ordering/contracts";
import { requireStaff, reply, failure, jsonBody } from "@/ordering/http";

export const dynamic = "force-dynamic";

const createBody = z
  .object({
    username: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9._-]+$/),
    password: z.string().min(8).max(200),
    role: z.enum(["admin", "branch_staff"]),
    branchIds: z.array(branchId).optional(),
    branchId: branchId.nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.role === "admin") {
      if (value.branchId != null || (value.branchIds?.length ?? 0) > 0) {
        ctx.addIssue({ code: "custom", message: "admin has no branches" });
      }
      return;
    }
    const ids = value.branchIds ?? (value.branchId ? [value.branchId] : []);
    if (ids.length === 0)
      ctx.addIssue({ code: "custom", message: "branch required" });
  });

export async function GET() {
  try {
    await requireStaff(undefined, "users");
    return reply(await listStaff());
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    const staff = await requireStaff(request, "users");
    const input = createBody.parse(await jsonBody(request));
    const branchIds =
      input.role === "admin"
        ? []
        : (input.branchIds ?? (input.branchId ? [input.branchId] : []));
    return reply(
      await createStaff(
        staff,
        {
          username: input.username,
          password: input.password,
          role: input.role,
          branchIds,
        },
        auditContext(request, staff.username),
      ),
      201,
    );
  } catch (error) {
    return failure(error);
  }
}
