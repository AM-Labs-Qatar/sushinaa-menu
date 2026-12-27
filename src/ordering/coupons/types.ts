import type { OrderStatus, PaymentMethod } from "@/ordering/status";

export const COUPON_KINDS = ["percent", "amount"] as const;
export type CouponKind = (typeof COUPON_KINDS)[number];

export const COUPON_STATUSES = [
  "available",
  "held",
  "redeemed",
  "disabled",
] as const;
export type CouponStatus = (typeof COUPON_STATUSES)[number];

/** Single-use codes keep the status lifecycle. Multi-use codes stay available and count uses. */
export const COUPON_USAGE_MODES = ["single", "multi"] as const;
export type CouponUsageMode = (typeof COUPON_USAGE_MODES)[number];

export const COUPON_CHANNELS = ["all", "online", "pos"] as const;
export type CouponChannels = (typeof COUPON_CHANNELS)[number];
/** Where an order is placed: the pickup website or Staff Punch at the counter. */
export type OrderChannel = Exclude<CouponChannels, "all">;

export const COUPON_ERRORS = [
  "INVALID_CODE",
  "INVALID_VALUE",
  "EXPIRES_REQUIRED",
  "NOT_FOUND",
  "UNAVAILABLE",
  "EXPIRED",
  "NON_POSITIVE",
  "CONFLICT",
  "MIN_ORDER_NOT_MET",
  "NOT_STARTED",
  "USAGE_LIMIT_REACHED",
  "ALREADY_USED_BY_CUSTOMER",
  "BRANCH_NOT_ELIGIBLE",
  "CHANNEL_NOT_ELIGIBLE",
  "PAUSED",
] as const;
export type CouponErrorCode = (typeof COUPON_ERRORS)[number];

export type CouponErrorDetail = { shortfallMinor?: number; startsAt?: string };

export class CouponError extends Error {
  constructor(
    public code: CouponErrorCode,
    public detail: CouponErrorDetail = {},
  ) {
    super(code);
  }
}

/** Who may use a code, when, and how much it can take off. */
export type CouponRules = {
  usageMode: CouponUsageMode;
  /** null = unlimited. */
  maxUses: number | null;
  onePerCustomer: boolean;
  minOrderMinor: number;
  /** Cap on a percent discount; null = no cap. */
  maxDiscountMinor: number | null;
  /** null = every branch. */
  branchIds: string[] | null;
  channels: CouponChannels;
  /** null = live from creation. */
  startsAt: string | null;
  /** null = no end date. */
  expiresAt: string | null;
};

export type Coupon = CouponRules & {
  id: string;
  code: string;
  kind: CouponKind;
  value: number;
  status: CouponStatus;
  usesCount: number;
  pausedAt: string | null;
  heldOrderId: string | null;
  heldAt: string | null;
  redeemedOrderId: string | null;
  redeemedAt: string | null;
  /** Kitchen order number when held/redeemed; null if unknown or unused. */
  orderNumber: number | null;
  /** Linked order fields for staff routing; null when unused or order missing. */
  orderStatus: OrderStatus | null;
  orderPaymentMethod: PaymentMethod | null;
  orderPaidAt: string | null;
  /** Sadad transaction_number when paid via gateway; null for mock/pickup/unpaid. */
  paymentReference: string | null;
  /** Paid orders only. Zero outside the admin list. */
  discountedMinor: number;
  attributedSalesMinor: number;
  disabledAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CouponSnapshot = {
  code: string;
  kind: CouponKind;
  value: number;
  discountMinor: number;
  maxDiscountMinor?: number | null;
};

export type CreateCouponInput = {
  code: string;
  kind: CouponKind;
  value: number;
} & Partial<Omit<CouponRules, "expiresAt">> & { expiresAt: string | null };

/** Rules an admin may change after a code is live. Kind, value and code stay fixed. */
export type CouponEdit = Partial<
  Pick<
    CouponRules,
    | "expiresAt"
    | "maxUses"
    | "minOrderMinor"
    | "maxDiscountMinor"
    | "branchIds"
    | "channels"
    | "onePerCustomer"
  >
>;

/** The order a code is checked against. Phones arrive normalised (974…); null when not given. */
export type CouponOrder = {
  subtotalMinor: number;
  branchId: string;
  channel: OrderChannel;
  customerPhone: string | null;
};

export type CouponContext = Omit<CouponOrder, "customerPhone"> & {
  now: Date;
  /** Held or redeemed uses by this customer's phone; 0 when no phone is known. */
  customerUses: number;
};

export type CouponEvaluation =
  | { kind: "valid"; discountMinor: number; totalMinor: number }
  | { kind: "min_order_not_met"; shortfallMinor: number }
  | { kind: "not_started"; startsAt: string }
  | { kind: "expired" }
  | { kind: "usage_limit_reached" }
  | { kind: "already_used_by_customer" }
  | { kind: "branch_not_eligible" }
  | { kind: "channel_not_eligible" }
  | { kind: "paused" }
  | { kind: "not_found" }
  /** A single-use code already held or used, or a disabled code. */
  | { kind: "unavailable" }
  /** The discount would leave nothing to pay. */
  | { kind: "non_positive" };

export function isCouponKind(value: string): value is CouponKind {
  return (COUPON_KINDS as readonly string[]).includes(value);
}

export function isCouponStatus(value: string): value is CouponStatus {
  return (COUPON_STATUSES as readonly string[]).includes(value);
}

export function isCouponUsageMode(value: string): value is CouponUsageMode {
  return (COUPON_USAGE_MODES as readonly string[]).includes(value);
}

export function isCouponChannels(value: string): value is CouponChannels {
  return (COUPON_CHANNELS as readonly string[]).includes(value);
}
