import type { MenuData } from "@/cms/schema";
import type { AuditContext } from "@/cms/audit";
import type { BranchScope } from "@/ordering/scope";
import {
  quoteCatalogLines,
  couponCheckoutError,
  type OrderSnapshot,
} from "@/ordering/checkout/quote";
import { CouponError } from "@/ordering/coupons/types";
import { assertStaffCreateAllowed } from "./policy";
import {
  findStaffReplay,
  persistStaffOrder,
  staffRequestHash,
} from "./persist";
import type { StaffCreateInput } from "./input";

export { staffCreateBody, type StaffCreateInput } from "./input";
export { assertStaffCreateAllowed } from "./policy";

export async function createStaffOrder(
  input: StaffCreateInput,
  menu: MenuData,
  revision: number,
  scope: BranchScope,
  ctx: AuditContext,
  createdBy: string,
  now = new Date(),
) {
  const branch = assertStaffCreateAllowed(menu, input.branchId, scope, now);
  const lines = quoteCatalogLines(input.lines, menu);
  const subtotalMinor = lines.reduce((n, line) => n + line.totalMinor, 0);
  const couponCode = input.couponCode.trim();
  // Replay first: a lost response must return the original ticket, and the
  // coupon it holds would fail a fresh preview with CONFLICT.
  const replay = await findStaffReplay({
    createdBy,
    idempotencyKey: input.idempotencyKey,
    requestHash: staffRequestHash({
      branchId: branch.slug,
      plate: input.plate,
      phone: input.phone,
      instructions: input.instructions,
      couponCode,
      lines,
      subtotalMinor,
    }),
  });
  if (replay) return replay;
  // A POS coupon mirrors the website flow: preview against the subtotal, attach
  // the snapshot, and hold the code in the same write as the order. The coupon
  // table loads only when a code is present (see quoteOrder): a static import
  // would capture CMS_DATABASE_URL before tests point it at a temporary file.
  let coupon: OrderSnapshot["coupon"];
  let totalMinor = subtotalMinor;
  if (couponCode) {
    const { previewCoupon } = await import("@/ordering/coupons/repository");
    try {
      const preview = await previewCoupon(
        couponCode,
        {
          subtotalMinor,
          branchId: branch.slug,
          channel: "pos",
          customerPhone: input.phone || null,
        },
        now,
      );
      coupon = preview.snapshot;
      totalMinor = preview.totalMinor;
    } catch (error) {
      if (error instanceof CouponError) throw couponCheckoutError(error);
      throw error;
    }
  }
  // Staff v1 only collects plate + optional phone — no name/vehicle. Empty brand (not a fake brand id).
  const snapshot: OrderSnapshot = {
    branchId: branch.slug,
    branchName: branch.name,
    customer: {
      name: "",
      phone: input.phone,
      plate: input.plate,
      brand: "" as OrderSnapshot["customer"]["brand"],
      colour: "",
      car: "",
      instructions: input.instructions,
    },
    collection: "car",
    lines,
    totalMinor,
    currency: "QAR",
    ...(coupon ? { coupon } : {}),
  };
  try {
    return await persistStaffOrder({
      snapshot,
      revision,
      plate: input.plate,
      phone: input.phone,
      instructions: input.instructions,
      couponCode,
      subtotalMinor,
      idempotencyKey: input.idempotencyKey,
      createdBy,
      ctx,
    });
  } catch (error) {
    // A code held by another order between preview and persist is unavailable
    // to this punch (not an idempotency conflict, which the UI words differently).
    if (error instanceof CouponError) {
      throw couponCheckoutError(
        error.code === "CONFLICT" ? new CouponError("UNAVAILABLE") : error,
      );
    }
    throw error;
  }
}
