import { CouponError, isCouponKind, type CouponKind } from "./types";

export type CouponOffer = {
  kind: CouponKind;
  value: number;
  maxDiscountMinor?: number | null;
};

export function couponOffer(input: {
  kind: string;
  value: number;
  maxDiscountMinor?: number | null;
}): CouponOffer {
  if (!isCouponKind(input.kind) || !Number.isInteger(input.value))
    throw new CouponError("INVALID_VALUE");
  if (input.kind === "percent" && (input.value < 1 || input.value > 99))
    throw new CouponError("INVALID_VALUE");
  if (input.kind === "amount" && input.value < 1)
    throw new CouponError("INVALID_VALUE");
  const cap = input.maxDiscountMinor ?? null;
  if (cap !== null && (!Number.isInteger(cap) || cap < 1))
    throw new CouponError("INVALID_VALUE");
  return {
    kind: input.kind,
    value: input.value,
    maxDiscountMinor: input.kind === "percent" ? cap : null,
  };
}

/** Half up. 1% of 150 minor is 2, not 1. A percent discount stops at its cap. */
export function couponDiscountMinor(
  subtotalMinor: number,
  offer: CouponOffer,
): number {
  const checked = couponOffer(offer);
  if (!Number.isInteger(subtotalMinor) || subtotalMinor < 0)
    throw new CouponError("INVALID_VALUE");
  if (checked.kind === "amount") return checked.value;
  const percent = Math.floor((subtotalMinor * checked.value + 50) / 100);
  return checked.maxDiscountMinor == null
    ? percent
    : Math.min(percent, checked.maxDiscountMinor);
}

export function applyOrderDiscount(subtotalMinor: number, offer: CouponOffer) {
  const discountMinor = couponDiscountMinor(subtotalMinor, offer);
  const totalMinor = subtotalMinor - discountMinor;
  if (discountMinor <= 0 || totalMinor <= 0)
    throw new CouponError("NON_POSITIVE");
  return { discountMinor, totalMinor };
}

/** Offer stored on an order snapshot, or null when the order has no usable coupon. */
export function couponFromSnapshot(raw: unknown): CouponOffer | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as {
    kind?: unknown;
    value?: unknown;
    maxDiscountMinor?: unknown;
  };
  if (
    (row.kind !== "percent" && row.kind !== "amount") ||
    typeof row.value !== "number"
  )
    return null;
  const cap = row.maxDiscountMinor;
  try {
    return couponOffer({
      kind: row.kind,
      value: row.value,
      maxDiscountMinor: typeof cap === "number" ? cap : null,
    });
  } catch {
    return null;
  }
}
