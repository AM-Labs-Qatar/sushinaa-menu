import { z } from "zod";
import { previewCoupon } from "@/ordering/coupons/repository";
import { CouponError } from "@/ordering/coupons/types";
import { branchId } from "@/ordering/contracts";
import { staffPhone } from "@/ordering/staff-create/input";
import {
  failure,
  jsonBody,
  OrderError,
  reply,
  requireStaff,
} from "@/ordering/http";
import { rateAllowed } from "@/ordering/rate-limit";
import { auditContext } from "@/cms/audit";

export const dynamic = "force-dynamic";

const previewBody = z
  .object({
    code: z.string().trim().min(1).max(32),
    subtotalMinor: z.number().int().min(0),
    branchId,
    phone: staffPhone,
  })
  .strict();

/** Staff preview for a POS coupon at punch time: same quote as the website preview, behind staff auth. */
export async function POST(request: Request) {
  try {
    const staff = await requireStaff(request, "orders");
    const ctx = auditContext(request, staff.username);
    if (!(await rateAllowed("staff", ctx.ip)))
      throw new OrderError("RATE_LIMIT", 429);
    const parsed = previewBody.parse(await jsonBody(request));
    const preview = await previewCoupon(parsed.code, {
      subtotalMinor: parsed.subtotalMinor,
      branchId: parsed.branchId,
      channel: "pos",
      customerPhone: parsed.phone || null,
    });
    return reply({
      code: preview.snapshot.code,
      discountMinor: preview.discountMinor,
      totalMinor: preview.totalMinor,
    });
  } catch (error) {
    if (error instanceof CouponError)
      return reply({ code: error.code, ...error.detail }, 409);
    return failure(error);
  }
}
