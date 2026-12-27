import { NOT_VOIDED } from "./visibility";

export type PrintPhase = "unprinted" | "claimed" | "printed";

export function printPhase(row: {
  print_count?: unknown;
  print_claim_id?: unknown;
  printed_at?: unknown;
}): PrintPhase {
  if (row.print_claim_id) return "claimed";
  if (Number(row.print_count ?? 0) > 0 || row.printed_at != null)
    return "printed";
  return "unprinted";
}

export function autoClaimSetSql() {
  return `print_claim_id=?, print_claimed_at=?`;
}

/**
 * Initial auto-print predicate: unprinted, printable, inside the auto-print
 * window, and either unclaimed or holding a stale claim from a tab that died
 * mid-print. Parameters: [staleIso, windowCutoffIso].
 */
export function autoClaimPredicate(printableSql: string) {
  return `${NOT_VOIDED} AND print_count=0 AND (print_claimed_at IS NULL OR print_claimed_at<=?) AND ${printableSql} AND COALESCE(paid_at, created_at)>=?`;
}

/**
 * Amended-order waiting predicate: already printed, edited since its last
 * confirmed print, still active and printable (before collected or cancelled),
 * and amended inside the auto-print window. Parameter: [windowCutoffIso].
 */
export function amendedWaitingPredicate(activePrintableSql: string) {
  return `${NOT_VOIDED} AND print_count>0 AND amended_at IS NOT NULL AND amended_at>COALESCE(last_printed_at, printed_at, '') AND ${activePrintableSql} AND amended_at>=?`;
}

/**
 * Amended auto-print claim predicate: waiting for amended reprint and either
 * unclaimed or holding a stale claim. Parameters: [staleIso, windowCutoffIso].
 */
export function amendedAutoClaimPredicate(activePrintableSql: string) {
  return `${NOT_VOIDED} AND print_count>0 AND amended_at IS NOT NULL AND amended_at>COALESCE(last_printed_at, printed_at, '') AND (print_claimed_at IS NULL OR print_claimed_at<=?) AND ${activePrintableSql} AND amended_at>=?`;
}

export function manualClaimPredicate(printableSql: string) {
  return `${NOT_VOIDED} AND print_count=0 AND ${printableSql} AND (print_claimed_at IS NULL OR print_claimed_at<=?)`;
}

export function reprintClaimPredicate(printableSql: string) {
  return `${NOT_VOIDED} AND printed_at IS NOT NULL AND ${printableSql} AND (print_claimed_at IS NULL OR print_claimed_at<=?)`;
}

/**
 * Confirm a claimed print. Setting last_printed_at to the claim timestamp
 * ensures any edit arriving while the ticket was printing still triggers a
 * follow-up amended reprint, while rapid edits before the claim coalesce.
 * Parameters: [confirmedAtIso, confirmedAtIso].
 */
export function confirmPrintSetSql() {
  return `printed_at=COALESCE(printed_at, ?), last_printed_at=COALESCE(print_claimed_at, ?), print_count=print_count+1, print_claim_id=NULL, print_claimed_at=NULL`;
}

export function claimStillLive(
  claimedAtMs: number,
  nowMs: number,
  claimMs: number,
) {
  return Boolean(claimedAtMs) && nowMs - claimedAtMs < claimMs;
}

export type SettlementPrintPhase = "unprinted" | "claimed" | "printed";

export function settlementPhase(row: {
  settlement_printed_at?: unknown;
  settlement_print_claim_id?: unknown;
}): SettlementPrintPhase {
  if (row.settlement_print_claim_id) return "claimed";
  if (row.settlement_printed_at != null) return "printed";
  return "unprinted";
}

export function settlementClaimSetSql() {
  return `settlement_print_claim_id=?, settlement_print_claimed_at=?`;
}

/** First settlement print: paid, never settlement-printed, claim free or stale. */
export function settlementAutoClaimPredicate() {
  return `${NOT_VOIDED} AND paid_at IS NOT NULL AND settlement_printed_at IS NULL AND (settlement_print_claimed_at IS NULL OR settlement_print_claimed_at<=?)`;
}

export function settlementManualClaimPredicate() {
  return settlementAutoClaimPredicate();
}

export function settlementReprintClaimPredicate() {
  return `${NOT_VOIDED} AND paid_at IS NOT NULL AND settlement_printed_at IS NOT NULL AND (settlement_print_claimed_at IS NULL OR settlement_print_claimed_at<=?)`;
}

export function settlementConfirmSetSql() {
  return `settlement_printed_at=COALESCE(settlement_printed_at, ?), settlement_print_claim_id=NULL, settlement_print_claimed_at=NULL`;
}
