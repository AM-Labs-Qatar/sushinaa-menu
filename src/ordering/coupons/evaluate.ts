import { couponDiscountMinor } from "./discount";
import {
  CouponError,
  type Coupon,
  type CouponContext,
  type CouponErrorCode,
  type CouponEvaluation,
} from "./types";

type Rejection = Exclude<CouponEvaluation, { kind: "valid" }>;

const ERROR_CODE = {
  min_order_not_met: "MIN_ORDER_NOT_MET",
  not_started: "NOT_STARTED",
  expired: "EXPIRED",
  usage_limit_reached: "USAGE_LIMIT_REACHED",
  already_used_by_customer: "ALREADY_USED_BY_CUSTOMER",
  branch_not_eligible: "BRANCH_NOT_ELIGIBLE",
  channel_not_eligible: "CHANNEL_NOT_ELIGIBLE",
  paused: "PAUSED",
  not_found: "NOT_FOUND",
  unavailable: "UNAVAILABLE",
  non_positive: "NON_POSITIVE",
} as const satisfies Record<Rejection["kind"], CouponErrorCode>;

export function evaluateCoupon(
  coupon: Coupon | null,
  context: CouponContext,
): CouponEvaluation {
  if (!coupon) return { kind: "not_found" };
  const at = context.now.toISOString();
  if (coupon.status === "disabled" || coupon.status === "redeemed")
    return { kind: "unavailable" };
  if (coupon.pausedAt) return { kind: "paused" };
  if (coupon.expiresAt && coupon.expiresAt <= at) return { kind: "expired" };
  if (coupon.startsAt && coupon.startsAt > at)
    return { kind: "not_started", startsAt: coupon.startsAt };
  if (coupon.usageMode === "single" && coupon.status !== "available")
    return { kind: "unavailable" };
  if (coupon.maxUses !== null && coupon.usesCount >= coupon.maxUses)
    return { kind: "usage_limit_reached" };
  if (coupon.channels !== "all" && coupon.channels !== context.channel)
    return { kind: "channel_not_eligible" };
  if (coupon.branchIds && !coupon.branchIds.includes(context.branchId))
    return { kind: "branch_not_eligible" };
  if (coupon.onePerCustomer && context.customerUses > 0)
    return { kind: "already_used_by_customer" };
  if (context.subtotalMinor < coupon.minOrderMinor) {
    return {
      kind: "min_order_not_met",
      shortfallMinor: coupon.minOrderMinor - context.subtotalMinor,
    };
  }
  const discountMinor = couponDiscountMinor(context.subtotalMinor, coupon);
  const totalMinor = context.subtotalMinor - discountMinor;
  if (discountMinor <= 0 || totalMinor <= 0) return { kind: "non_positive" };
  return { kind: "valid", discountMinor, totalMinor };
}

export type CouponListState =
  | "active"
  | "scheduled"
  | "paused"
  | "exhausted"
  | "expired"
  | "held"
  | "disabled";

/** What the admin list shows for a code right now. */
export function couponListState(coupon: Coupon, now: Date): CouponListState {
  const at = now.toISOString();
  if (coupon.status === "disabled") return "disabled";
  if (coupon.status === "redeemed") return "exhausted";
  if (coupon.status === "held") return "held";
  if (coupon.pausedAt) return "paused";
  if (coupon.expiresAt && coupon.expiresAt <= at) return "expired";
  if (coupon.maxUses !== null && coupon.usesCount >= coupon.maxUses)
    return "exhausted";
  if (coupon.startsAt && coupon.startsAt > at) return "scheduled";
  return "active";
}

export function rejectionError(evaluation: Rejection): CouponError {
  return new CouponError(ERROR_CODE[evaluation.kind], {
    ...(evaluation.kind === "min_order_not_met"
      ? { shortfallMinor: evaluation.shortfallMinor }
      : {}),
    ...(evaluation.kind === "not_started"
      ? { startsAt: evaluation.startsAt }
      : {}),
  });
}
