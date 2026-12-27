import { z } from "zod";
import { couponRuleFields, couponRules } from "@/ordering/coupons/input";
import {
  disableCoupon,
  editCoupon,
  releaseHeldCoupon,
  setCouponPaused,
} from "@/ordering/coupons/repository";
import { CouponError } from "@/ordering/coupons/types";
import {
  OrderError,
  failure,
  jsonBody,
  reply,
  requireStaff,
} from "@/ordering/http";

export const dynamic = "force-dynamic";

const disableBody = z.object({}).strict();
const releaseBody = z.object({ action: z.literal("release") }).strict();
const pauseBody = z.object({ action: z.enum(["pause", "resume"]) }).strict();
const editBody = z
  .object({ action: z.literal("edit"), ...couponRuleFields })
  .strict();
const postBody = z.union([releaseBody, pauseBody, editBody, disableBody]);

function asHttp(error: unknown) {
  if (error instanceof CouponError) {
    const status =
      error.code === "NOT_FOUND" ? 404 : error.code === "CONFLICT" ? 409 : 400;
    return failure(new OrderError(error.code, status));
  }
  return failure(error);
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaff(request, "users");
    const body = postBody.parse(await jsonBody(request));
    const id = (await params).id;
    if (!("action" in body)) return reply(await disableCoupon(id));
    if (body.action === "release") return reply(await releaseHeldCoupon(id));
    if (body.action === "edit")
      return reply(await editCoupon(id, couponRules(body)));
    return reply(await setCouponPaused(id, body.action === "pause"));
  } catch (error) {
    return asHttp(error);
  }
}
