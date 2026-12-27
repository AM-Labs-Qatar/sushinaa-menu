/** Default retention when ORDER_RETENTION_DAYS is unset or blank. */
export const DEFAULT_ORDER_RETENTION_DAYS = 90;
export const MAX_ORDER_RETENTION_DAYS = 3650;
/** Historical stamp used when purge_after was written; backfill must not read ORDER_RETENTION_DAYS. */
export const LEGACY_PURGE_AFTER_DAYS = 90;

/** Positive integer days, max 3650. Unset/blank → 90. Invalid → throw (cron fails visibly). */
export function orderRetentionDays(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.ORDER_RETENTION_DAYS;
  if (raw == null || String(raw).trim() === "")
    return DEFAULT_ORDER_RETENTION_DAYS;
  const n = Number(String(raw).trim());
  if (!Number.isInteger(n) || n <= 0 || n > MAX_ORDER_RETENTION_DAYS) {
    throw new Error(
      `ORDER_RETENTION_DAYS must be an integer from 1 to ${MAX_ORDER_RETENTION_DAYS}`,
    );
  }
  return n;
}

export function retentionCutoffIso(
  now = new Date(),
  days = orderRetentionDays(),
) {
  return new Date(now.getTime() - days * 86_400_000).toISOString();
}

/** Infer closed_at for a legacy row. Uses hard-coded 90d for purge_after — never ORDER_RETENTION_DAYS. */
export function inferClosedAt(row: {
  purge_after?: unknown;
  voided_at?: unknown;
  updated_at?: unknown;
  status?: unknown;
}): string | null {
  if (row.purge_after != null && String(row.purge_after)) {
    const at = Date.parse(String(row.purge_after));
    if (Number.isFinite(at)) {
      return new Date(at - LEGACY_PURGE_AFTER_DAYS * 86_400_000).toISOString();
    }
  }
  if (row.voided_at != null && String(row.voided_at))
    return String(row.voided_at);
  const status = String(row.status ?? "");
  if (
    ["completed", "cancelled", "refunded"].includes(status) &&
    row.updated_at != null &&
    String(row.updated_at)
  ) {
    return String(row.updated_at);
  }
  return null;
}
