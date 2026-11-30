import type { StorefrontMode } from "@/storefront/resolve";

/**
 * Which kitchen owns the ticket. One owner for this decision.
 *
 * - `pickup` — car-collection; CMS live Orders
 * - `staff` — staff-punched at branch; CMS live Orders
 *
 * Guest on-site (`menu.*`) is view-only; there is no restaurant kitchen surface.
 */
export type OrderSurface = "pickup" | "staff";

export const ORDER_SURFACE_PICKUP: OrderSurface = "pickup";
export const ORDER_SURFACE_STAFF: OrderSurface = "staff";

/** Kitchen destination for a surface — CMS only. */
export type KitchenDestination = "cms";

export function kitchenDestination(_surface: OrderSurface): KitchenDestination {
  return "cms";
}

/** Map customer storefront mode → order kitchen surface. Never maps to staff. */
export function orderSurfaceFromStorefront(_mode: StorefrontMode): OrderSurface {
  // Guest checkout only runs on order.* (pickup); menu.* is view-only.
  return ORDER_SURFACE_PICKUP;
}

/**
 * Surfaces that appear on the CMS board.
 * Legacy NULL (pre-column) counts as pickup.
 * SQL fragment only — compose with payment visibility at the visibility layer.
 */
export const ORDER_SURFACE_CMS_SQL = `(COALESCE(order_surface, 'pickup') IN ('pickup', 'staff'))`;

export function isOrderSurface(value: unknown): value is OrderSurface {
  return value === "pickup" || value === "staff";
}

/**
 * Kitchen ticket fulfilment line (thermal print / staff ticket).
 */
export function kitchenFulfilmentLabel(surface: OrderSurface): string {
  if (surface === ORDER_SURFACE_STAFF) return "STAFF POS";
  return "CAR PICKUP";
}

/**
 * Left phrase on the thermal source row. Staff tickets are punched in Admin,
 * not a website order — omit the website channel label.
 */
export function kitchenChannelLabel(surface: OrderSurface): string {
  if (surface === ORDER_SURFACE_STAFF) return "";
  return "Website order";
}

/**
 * Lead phrase for kitchen address copy.
 */
export function kitchenAddressLead(surface: OrderSurface): string {
  if (surface === ORDER_SURFACE_STAFF) return "At restaurant · staff";
  return "Car collection";
}
