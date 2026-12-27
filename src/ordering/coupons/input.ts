import { z } from "zod";
import { branchId } from "@/ordering/contracts";
import {
  COUPON_CHANNELS,
  CouponError,
  type CouponEdit,
  type CouponKind,
} from "./types";

const qar = z.string().trim().min(1).max(12);
export const when = z.string().trim().min(1).max(40);
/** Rules shared by create and edit. Money arrives as QAR text, like the coupon value. */
export const couponRuleFields = {
  maxUses: z.number().int().min(1).max(1_000_000).nullable().optional(),
  onePerCustomer: z.boolean().optional(),
  minOrder: qar.nullable().optional(),
  maxDiscount: qar.nullable().optional(),
  branchIds: z.array(branchId).min(1).max(20).nullable().optional(),
  channels: z.enum(COUPON_CHANNELS).optional(),
  expiresAt: when.nullable().optional(),
};

/** Parsed rule fields, leaving out the ones the body did not send. */
export function couponRules(
  body: z.infer<z.ZodObject<typeof couponRuleFields>>,
): CouponEdit {
  const minor = (raw: string | null) =>
    raw === null ? null : storedValue("amount", raw);
  return {
    ...(body.maxUses !== undefined && { maxUses: body.maxUses }),
    ...(body.onePerCustomer !== undefined && {
      onePerCustomer: body.onePerCustomer,
    }),
    ...(body.minOrder !== undefined && {
      minOrderMinor: minor(body.minOrder) ?? 0,
    }),
    ...(body.maxDiscount !== undefined && {
      maxDiscountMinor: minor(body.maxDiscount),
    }),
    ...(body.branchIds !== undefined && { branchIds: body.branchIds }),
    ...(body.channels !== undefined && { channels: body.channels }),
    ...(body.expiresAt !== undefined && { expiresAt: body.expiresAt }),
  };
}

export function storedValue(kind: CouponKind, raw: string): number {
  if (kind === "percent") {
    if (!/^\d{1,2}$/.test(raw)) throw new CouponError("INVALID_VALUE");
    return Number(raw);
  }
  const match = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) throw new CouponError("INVALID_VALUE");
  const minor =
    Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(minor) || minor < 1)
    throw new CouponError("INVALID_VALUE");
  return minor;
}
