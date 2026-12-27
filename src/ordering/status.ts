export const statuses = [
  "placed",
  "paid",
  "accepted",
  "preparing",
  "ready",
  "completed",
  "cancelled",
  "refunded",
] as const;
export type OrderStatus = (typeof statuses)[number];
export type PaymentMethod =
  | "pay_at_pickup"
  | "mock"
  | "sadad"
  | "sadad_app"
  | "counter"
  | "cash"
  | "card"
  | "split";
const next: Record<OrderStatus, readonly OrderStatus[]> = {
  placed: ["accepted", "cancelled"],
  paid: ["accepted", "cancelled"],
  accepted: ["preparing", "cancelled"],
  // completed from preparing = collect payment before / without Mark ready (staff counter).
  preparing: ["ready", "completed", "cancelled"],
  ready: ["completed", "cancelled"],
  cancelled: ["refunded"],
  completed: ["refunded"],
  refunded: [],
};
export function isTransitionEdge(from: OrderStatus, to: OrderStatus) {
  return next[from].includes(to);
}
export function allowedTransitions(status: OrderStatus, paidAt: string | null) {
  return next[status].filter((s) => s !== "refunded" || Boolean(paidAt));
}
export function canTransition(
  from: OrderStatus,
  to: OrderStatus,
  paidAt: string | null,
) {
  return allowedTransitions(from, paidAt).includes(to);
}
export const staffGroups = {
  received: ["placed", "paid"],
  preparing: ["accepted", "preparing"],
  ready: ["ready"],
  collected: ["completed"],
  cancelled: ["cancelled", "refunded"],
} as const;
export type StaffStatus = keyof typeof staffGroups;
// Arabic labels supplied by the restaurant brief.
export const staffLabels: Record<StaffStatus, { en: string; ar: string }> = {
  received: { en: "Received", ar: "تم الاستلام" },
  preparing: { en: "Preparing", ar: "قيد التحضير" },
  ready: { en: "Ready", ar: "جاهز" },
  collected: { en: "Collected", ar: "تم التسليم" },
  cancelled: { en: "Cancelled", ar: "ملغي" },
};
export const printableStatuses = [
  "paid",
  "accepted",
  "preparing",
  "ready",
  "completed",
] as const;
/** Active printable kitchen statuses: eligible for amended auto-reprints (before collected or cancelled). */
export const activePrintableStatuses = [
  "paid",
  "accepted",
  "preparing",
  "ready",
] as const;
/** Live kitchen queue: still being worked, not yet terminal. */
export const activeStatuses = [
  "placed",
  "paid",
  "accepted",
  "preparing",
  "ready",
] as const;
/** Accepted by the kitchen or later: the order is approved, so staff edits need a supervisor PIN. */
export const approvedStatuses = ["accepted", "preparing", "ready"] as const;
/** Finished collection outcomes. */
export const terminalStatuses = ["completed", "cancelled", "refunded"] as const;
export function isPrintable(status: string) {
  return (printableStatuses as readonly string[]).includes(status);
}
/** SQL `status IN (...)` for a fixed status list we own. */
export function statusInSql(list: readonly string[]) {
  return `status IN (${list.map((status) => `'${status}'`).join(",")})`;
}
export function staffStatus(status: OrderStatus): StaffStatus {
  return (Object.keys(staffGroups) as StaffStatus[]).find((k) =>
    (staffGroups[k] as readonly string[]).includes(status),
  )!;
}
