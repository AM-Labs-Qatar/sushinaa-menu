import { z } from "zod";
import { currentStaff } from "@/cms/auth";
import { generateCode } from "@/ordering/coupons/code";
import { createCoupon, listCoupons } from "@/ordering/coupons/repository";
import {
  couponRuleFields,
  couponRules,
  storedValue,
  when,
} from "@/ordering/coupons/input";
import { CouponError } from "@/ordering/coupons/types";
import {
  OrderError,
  failure,
  jsonBody,
  reply,
  requireStaff,
  writeAccess,
} from "@/ordering/http";
import {
  checkSupervisorApproval,
  consumeSupervisorApproval,
} from "@/ordering/supervisor-approval";

export const dynamic = "force-dynamic";

const generateBody = z.object({ generate: z.literal(true) }).strict();
const createBody = z
  .object({
    code: z.string().trim().min(1).max(32),
    kind: z.enum(["percent", "amount"]),
    value: z.string().trim().min(1).max(12),
    usageMode: z.enum(["single", "multi"]).optional(),
    startsAt: when.nullable().optional(),
    ...couponRuleFields,
  })
  .strict();
const postBody = z.union([generateBody, createBody]);

function asHttp(error: unknown) {
  if (error instanceof CouponError) {
    const status =
      error.code === "NOT_FOUND" ? 404 : error.code === "CONFLICT" ? 409 : 400;
    return failure(new OrderError(error.code, status));
  }
  return failure(error);
}

export async function GET() {
  try {
    await requireStaff(undefined, "users");
    return reply(await listCoupons());
  } catch (error) {
    return asHttp(error);
  }
}

export async function POST(request: Request) {
  try {
    writeAccess(request);
    const body = postBody.parse(await jsonBody(request));
    const generating = "generate" in body;
    await couponAuthor(request, generating);
    if ("generate" in body) return reply({ code: generateCode() });
    return reply(
      await createCoupon({
        code: body.code,
        kind: body.kind,
        value: storedValue(body.kind, body.value),
        usageMode: body.usageMode,
        startsAt: body.startsAt ?? null,
        ...couponRules(body),
        expiresAt: body.expiresAt ?? null,
      }),
      201,
    );
  } catch (error) {
    return asHttp(error);
  }
}

/**
 * Coupon creation: admins create directly. Branch staff create once with a
 * supervisor approval for their branch. Generating a random code string has
 * no side effect, so it only checks the approval without consuming it.
 */
async function couponAuthor(request: Request, generating: boolean) {
  const user = await currentStaff();
  if (!user) throw new OrderError("UNAUTHENTICATED", 401);
  if (user.role === "admin") return user;
  if (user.role === "branch_staff" && user.branchScope.kind === "branch") {
    const token = request.headers.get("x-supervisor-approval");
    if (!token) throw new OrderError("FORBIDDEN", 403);
    const approval = {
      token,
      action: "coupon_generate" as const,
      branchId: user.branchScope.branchId,
      actor: user.username,
    };
    if (generating) {
      if (await checkSupervisorApproval(approval)) return user;
    } else {
      await consumeSupervisorApproval(approval);
      return user;
    }
  }
  throw new OrderError("FORBIDDEN", 403);
}
