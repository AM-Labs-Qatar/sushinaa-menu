import { z } from "zod";
import { BRANCHES, type BranchId } from "@/branches/branches";
import { statuses, type OrderStatus, type PaymentMethod } from "./status";
import type { OrderSnapshot } from "./checkout/quote";
import { isCardLast4, TENDER_KINDS, type TenderLine } from "./counter-tender";
import { SUPERVISOR_PIN_ACTIONS } from "./supervisor-actions";
export const orderId = z.string().regex(/^SU-[0-9a-f-]{36}$/);
export const branchId = z.custom<BranchId>(
  (v) => typeof v === "string" && BRANCHES.some((b) => b.slug === v),
);
const date = z.iso.date();
export const orderQuery = z
  .object({
    status: z.enum([...statuses, "received", "collected"]).optional(),
    branch: branchId.optional(),
    from: date.optional(),
    to: date.optional(),
    q: z.string().trim().min(1).max(80).optional(),
    view: z.enum(["active", "history", "voided"]).optional(),
    unprinted: z.literal("1").optional(),
    surface: z.enum(["pickup", "staff"]).optional(),
    /** Soft filter: only tickets punched by the signed-in staff user (server binds username). */
    mine: z.literal("1").optional(),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    since: orderId.optional(),
    arrivedSince: z.iso.datetime().optional(),
    amendedSince: z.iso.datetime().optional(),
    /** The order_activity version from the last poll; a match returns { unchanged: true } without the board queries. */
    version: z.string().max(80).optional(),
  })
  .strict()
  .refine((v) => !v.from || !v.to || v.from <= v.to);
export type OrderQuery = z.infer<typeof orderQuery>;

// Fixed reason codes keep arbitrary names/phones out of immutable audit labels.
export const cancellationReasons = [
  "customer_request",
  "unavailable",
  "duplicate",
  "branch_closed",
] as const;
export const tenderLineSchema = z
  .object({
    kind: z.enum(TENDER_KINDS),
    amountMinor: z.number().int().positive(),
    cardLast4: z.string().refine(isCardLast4).optional(),
  })
  .strict();
export const statusReasons = [
  ...cancellationReasons,
  "staff_error",
  "test_order",
  "created_in_error",
  "other",
] as const;
export const statusBody = z
  .object({
    to: z.enum(statuses),
    expected: z.enum(statuses),
    recordPayment: z.boolean().optional(),
    // Empty tenders allowed only when server-computed due is 0 (validateTenders).
    tenders: z.array(tenderLineSchema).max(2).optional(),
    reason: z.enum(statusReasons).optional(),
    note: z.string().trim().max(200).optional(),
    refundHandled: z.boolean().optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.to !== "cancelled" ||
      Boolean(
        v.reason &&
        (cancellationReasons as readonly string[]).includes(v.reason),
      ),
  )
  .refine((v) => v.to !== "refunded" || Boolean(v.reason))
  .refine(
    (v) =>
      v.to !== "refunded" || v.reason !== "other" || Boolean(v.note?.trim()),
    { message: "A note is required when the reason is Other" },
  );
export type StatusInput = z.infer<typeof statusBody>;

// Admin correction of a settled counter order's payment method. The reason is
// free text for the audit log; the tenders are re-validated server-side
// against the order total (validateTenders), so an empty array is only valid
// for a zero-due order.
export const paymentCorrectionBody = z
  .object({
    tenders: z.array(tenderLineSchema).max(2),
    reason: z.string().trim().min(1).max(200),
  })
  .strict();
export type PaymentCorrectionInput = z.infer<typeof paymentCorrectionBody>;

// Admin void of an invoice. A void is a soft delete: the order stays in the
// database with void metadata and reason, is hidden from lists, sales and
// exports by default, and is visible in the admin voided view and the audit
// log. The reason is a fixed code so it stays readable in audit labels; the
// note carries the free-text detail and is mandatory for 'other'.
export const voidReasonCodes = [
  "duplicate",
  "staff_error",
  "test_order",
  "created_in_error",
  "other",
] as const;
export type VoidReasonCode = (typeof voidReasonCodes)[number];
export const voidOrderBody = z
  .object({
    reason: z.enum(voidReasonCodes),
    note: z.string().trim().max(200).optional(),
    // Sadad-paid orders carry no in-app refund path once collected, so the
    // admin attests the Sadad refund was handled outside the app instead.
    refundHandled: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.reason !== "other" || Boolean(v.note?.trim()), {
    message: "A note is required when the reason is Other",
  });
export type VoidOrderInput = z.infer<typeof voidOrderBody>;

/** One owner for the Sadad refund attestation gate shared by API and UI. */
export function voidNeedsRefundAttestation(order: {
  paymentMethod: string;
  paidAt: string | null;
  status: string;
}): boolean {
  return (
    order.paymentMethod === "sadad" &&
    Boolean(order.paidAt) &&
    order.status !== "refunded"
  );
}

// Supervisor PIN. One PIN per branch, set by an admin, approving sensitive
// staff actions. The PIN itself is exactly 4 digits and is never returned;
// verify issues a short-lived single-action approval token instead.
export const supervisorPinBody = z
  .object({
    branchId: z.string().min(1).max(40),
    pin: z.string().min(4).max(4),
  })
  .strict();
export type SupervisorPinInput = z.infer<typeof supervisorPinBody>;
export const verifySupervisorPinBody = z
  .object({
    branchId: z.string().min(1).max(40),
    pin: z.string().min(4).max(4),
    action: z.enum(SUPERVISOR_PIN_ACTIONS),
    orderId: orderId.optional(),
  })
  .strict();
export type VerifySupervisorPinInput = z.infer<typeof verifySupervisorPinBody>;

// Cashier open/close of day shifts.
export const shiftId = z.string().regex(/^SH-[0-9a-f-]{36}$/);
const denominationQty = z.number().int().min(0).max(1_000_000);
export const denominationBreakdownBody = z
  .object({
    "500": denominationQty.optional(),
    "200": denominationQty.optional(),
    "100": denominationQty.optional(),
    "50": denominationQty.optional(),
    "10": denominationQty.optional(),
    "5": denominationQty.optional(),
    "1": denominationQty.optional(),
  })
  .strict();
export const shiftsQuery = z
  .object({
    branch: branchId.optional(),
  })
  .strict();
export const openShiftBody = z
  .object({
    branchId: branchId,
    openingFloatMinor: z.number().int().min(0).max(100_000_000),
    openingFloatDenominations: denominationBreakdownBody.optional(),
  })
  .strict();
export const closeShiftBody = z
  .object({
    countedCashMinor: z.number().int().min(0).max(100_000_000),
    countedDenominations: denominationBreakdownBody.optional(),
    countedCardMinor: z.number().int().min(0).max(100_000_000).optional(),
    note: z.string().trim().max(300).optional(),
  })
  .strict();
export const closeBusinessDayBody = z
  .object({
    branchId: branchId,
  })
  .strict();
export const businessDayId = z.string().regex(/^BD-[0-9a-f-]{36}$/);
export const cashMovementId = z.string().regex(/^CM-[0-9a-f-]{36}$/);
export const cashMovementKinds = ["pay_in", "pay_out", "safe_drop"] as const;
export const cashMovementBody = z
  .object({
    kind: z.enum(cashMovementKinds),
    amountMinor: z.number().int().positive().max(100_000_000),
    reason: z.string().trim().min(1).max(200),
  })
  .strict();
export const voidCashMovementBody = z
  .object({
    reason: z.string().trim().min(1).max(200),
  })
  .strict();
export type OrderSummary = {
  id: string;
  orderNumber: number | null;
  branchId: BranchId;
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  paidAt: string | null;
  totalMinor: number;
  currency: "QAR";
  createdAt: string;
  name: string;
  phone: string;
  plate: string;
  printCount: number;
  printedAt: string | null;
  arrivedAt: string | null;
  amendedAt?: string | null;
  updatedAt?: string;
  statusAt?: string;
  brandId?: string;
  orderSurface?: "pickup" | "staff";
  createdBy?: string | null;
  voidedAt: string | null;
  voidReason: VoidReasonCode | string | null;
  voidNote: string | null;
  items?: {
    dishId: string;
    name: string;
    nameAr: string;
    quantity: number;
    selection?: OrderSnapshot["lines"][number]["selection"];
  }[];
  itemCount?: number;
  hasNotes?: boolean;
};
export type OrderDetailData = OrderSummary & {
  customer: {
    name: string;
    phone: string;
    plate: string;
    colour: string;
    brand: string;
    car: string;
    instructions: string;
  };
  snapshot: Omit<OrderSnapshot, "customer"> & {
    version: number;
    menuRevision: number;
  };
  history: {
    at: string;
    from: OrderStatus;
    to: OrderStatus;
    reason: string | null;
  }[];
  contactRevealed: boolean;
  amendedAt: string | null;
  originalTotalMinor: number;
  currentLines: {
    id: string;
    name: string;
    nameAr: string;
    quantity: number;
    unitMinor: number;
    note: string;
    voided: boolean;
    compliment: boolean;
    selection: OrderSnapshot["lines"][number]["selection"];
    categoryName: string;
    dishId: string;
    discount:
      | { mode: "percent"; bp: number }
      | { mode: "amount"; amountMinor: number }
      | null;
  }[];
  discounts: {
    scope: "line" | "order";
    lineId: string | null;
    amountMinor: number;
  }[];
  edits: {
    kind: string;
    lineId: string | null;
    reasonCode: string;
    note: string | null;
  }[];
  owedBackMinor: number;
  tenders: TenderLine[];
  adjustments: {
    id: string;
    amountMinor: number;
    settledAt: string | null;
    createdAt: string;
  }[];
  tendersRequired: boolean;
  settlementPrintedAt: string | null;
};

/** Session-authorized customer receipt; excludes staff notes and internal audit data. */
export type CustomerReceiptDetails = {
  branchId: BranchId;
  customer: OrderSnapshot["customer"] | null;
  lines: (Pick<
    OrderSnapshot["lines"][number],
    | "dishId"
    | "name"
    | "nameAr"
    | "quantity"
    | "note"
    | "unitMinor"
    | "selection"
  > & {
    id: string;
    totalMinor: number;
    kind?: OrderSnapshot["lines"][number]["kind"];
    freeDips?: OrderSnapshot["lines"][number]["freeDips"];
    extras?: OrderSnapshot["lines"][number]["extras"];
  })[];
  discountMinor: number;
  coupon?: { code: string; discountMinor: number } | null;
};
