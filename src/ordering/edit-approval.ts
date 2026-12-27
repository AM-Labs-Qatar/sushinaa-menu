import { approvedStatuses } from "./status";
import type { EditBody } from "./edits";

export type StaffEditApprovalAction = "discount" | "edit_order";

/**
 * Whether a staff edit needs a supervisor PIN, and which action to verify.
 * Additive changes (new lines, qty up) stay PIN-free after kitchen acceptance
 * when they raise what the guest owes. Removals, qty reductions, discounts,
 * comps, and additive edits that only expand free/waived value still need one
 * once the order is accepted or already paid. Admin never needs a PIN here.
 */
export function staffEditApprovalAction(input: {
  role: string;
  status: string;
  paidAt: string | null | undefined;
  kind: EditBody["kind"];
  /** Current line qty when kind is qty; omit only when the line is unknown. */
  currentQuantity?: number;
  nextQuantity?: number;
  /**
   * True when an additive edit would not raise the order total (compliment,
   * 100% line/order discount, zero-priced line). Callers compute this from the
   * projected total when they can; omit only when the kind is not additive.
   */
  expandsFreeEntitlement?: boolean;
}): StaffEditApprovalAction | null {
  if (input.role === "admin") return null;
  if (input.kind === "order_discount" || input.kind === "line_discount")
    return "discount";

  const locked =
    (approvedStatuses as readonly string[]).includes(input.status) ||
    Boolean(input.paidAt);
  if (!locked) return null;

  if (input.kind === "add_item") {
    return input.expandsFreeEntitlement ? "edit_order" : null;
  }
  if (input.kind === "qty") {
    const current = input.currentQuantity;
    const next = input.nextQuantity;
    if (
      typeof current === "number" &&
      typeof next === "number" &&
      next > current &&
      !input.expandsFreeEntitlement
    ) {
      return null;
    }
    return "edit_order";
  }

  return "edit_order";
}
