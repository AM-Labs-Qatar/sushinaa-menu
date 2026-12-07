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
