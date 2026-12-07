/** Shared Sadad online-pay windows. One owner for display expiry and reconciler cancel. */
export const SADAD_PAYMENT_EXPIRY_MS = 30 * 60_000;
/** Reconciler ignores fresher placed orders (customer may still be on the hosted page). */
export const SADAD_RECONCILE_MIN_AGE_MS = 5 * 60_000;
/** Admin Payments surfaces placed Sadad older than this as stuck. */
export const SADAD_STUCK_ALERT_AGE_MS = 60 * 60_000;
/**
 * First-run safety: ignore placed Sadad older than this unless forceMaxAge.
 * Stops a cold enable from bulk-cancelling historical unpaid rows.
 */
export const SADAD_RECONCILE_MAX_AGE_MS = 48 * 60 * 60_000;
