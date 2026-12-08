import { approvedStatuses } from './status';
import type { EditBody } from './edits';

export type StaffEditApprovalAction = 'discount' | 'edit_order';

/**
 * Whether a staff edit needs a supervisor PIN, and which action to verify.
 * Additive changes (new lines, qty up) stay PIN-free after kitchen acceptance.
 * Removals, qty reductions, discounts, and other value changes still need one
 * once the order is accepted or already paid. Admin never needs a PIN here.
 */
export function staffEditApprovalAction(input: {
  role: string;
  status: string;
  paidAt: string | null | undefined;
  kind: EditBody['kind'];
  /** Current line qty when kind is qty; omit only when the line is unknown. */
  currentQuantity?: number;
  nextQuantity?: number;
  /** True when the qty target line is already an admin compliment. */
  lineComplimentary?: boolean;
}): StaffEditApprovalAction | null {
  if (input.role === 'admin') return null;
  if (input.kind === 'order_discount' || input.kind === 'line_discount') return 'discount';

  const locked = (approvedStatuses as readonly string[]).includes(input.status) || Boolean(input.paidAt);
  if (!locked) return null;

  if (input.kind === 'add_item') return null;
  if (input.kind === 'qty') {
    const current = input.currentQuantity;
    const next = input.nextQuantity;
    // Raising qty on a compliment multiplies free units; that still needs a PIN.
    if (
      typeof current === 'number'
      && typeof next === 'number'
      && next > current
      && !input.lineComplimentary
    ) {
      return null;
    }
    return 'edit_order';
  }

  return 'edit_order';
}
