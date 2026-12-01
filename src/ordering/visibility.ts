import { ORDER_SURFACE_CMS_SQL } from "./surface";

/** A voided invoice stays in the database but is out of the live flow: no list, sale, print, edit, collect or status change touches it. */
export const NOT_VOIDED = "voided_at IS NULL";
export const IS_VOIDED = "voided_at IS NOT NULL";
/** Non-cancelled, non-refunded orders eligible for net sales and shift totals. */
export const NOT_CANCELLED = "status NOT IN ('cancelled', 'refunded')";

/** Payment gate for a pickup kitchen ticket: pay-at-pickup, or online after paid_at. */
export const KITCHEN_VISIBLE = "(payment_method='pay_at_pickup' OR paid_at IS NOT NULL)";

/**
 * CMS live Orders board.
 * - Pickup: payment-visible (pay-at-pickup or paid).
 * - Staff: always (counter unsettled or settled cash/card/split).
 */
export const CMS_KITCHEN = `(((COALESCE(order_surface, 'pickup') = 'pickup' AND ${KITCHEN_VISIBLE}) OR (order_surface = 'staff')) AND ${ORDER_SURFACE_CMS_SQL})`;
