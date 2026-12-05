import { OrderError } from "./errors";

export const TENDER_KINDS = ["cash", "card", "sadad_app"] as const;
export type TenderKind = (typeof TENDER_KINDS)[number];

export type TenderLine = { kind: TenderKind; amountMinor: number; cardLast4?: string };

/** Last 4 digits of the card, exactly 4 digits. Cash and Sadad lines carry none. */
export function isCardLast4(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}$/.test(value);
}

/** Settled counter payment_method values allowed on orders & payment correction. */
export const COUNTER_PAYMENT_METHODS = ["cash", "card", "split", "sadad_app"] as const;
export type CounterPaymentMethod = (typeof COUNTER_PAYMENT_METHODS)[number];

/** True when a payment_method string represents a settled counter payment. */
export function isCounterPaymentMethod(value: string): value is CounterPaymentMethod {
  return (COUNTER_PAYMENT_METHODS as readonly string[]).includes(value);
}

/** True for tender kinds persisted in `order_tenders` (`cash` and `card`; `sadad_app` lives on `orders.payment_method`). */
export function isStoredTenderKind(kind: TenderKind): kind is "cash" | "card" {
  return kind === "cash" || kind === "card";
}

/** Effective tenders for a settled order, reconstructing `sadad_app` when no rows exist in `order_tenders`. */
export function effectiveOrderTenders(
  paymentMethod: string,
  paidAt: string | null,
  totalMinor: number,
  stored: readonly TenderLine[],
): TenderLine[] {
  if (paymentMethod === "sadad_app" && paidAt && stored.length === 0 && totalMinor > 0) {
    return [{ kind: "sadad_app", amountMinor: totalMinor }];
  }
  return [...stored];
}

/** Unsettled staff POS method — kitchen-visible before Collected. */
export const COUNTER_PENDING = "counter" as const;

export function isTenderKind(value: unknown): value is TenderKind {
  return value === "cash" || value === "card" || value === "sadad_app";
}

/** True when completing this unpaid counter order requires tender lines. */
export function tendersRequiredForCollect(paymentMethod: string, paidAt: string | null): boolean {
  return paymentMethod === COUNTER_PENDING && paidAt == null;
}

/**
 * Validate tender lines for an order total.
 * Zero-due (100% discount): empty tenders only.
 * Otherwise 1–2 lines, each amount > 0, sum === totalMinor. Same-kind pairs
 * are allowed: a split can be cash+cash or card+card, each card line carrying
 * its own last 4 digits. Sadad never combines with another line.
 * Every card line must carry the card's last 4 digits; cash lines carry none.
 */
export function validateTenders(tenders: TenderLine[], totalMinor: number): TenderLine[] {
  if (!Number.isSafeInteger(totalMinor) || totalMinor < 0) throw new OrderError("INVALID_TENDER", 400);
  if (totalMinor === 0) {
    if (!Array.isArray(tenders) || tenders.length !== 0) throw new OrderError("INVALID_TENDER", 400);
    return [];
  }
  if (!Array.isArray(tenders) || tenders.length < 1 || tenders.length > 2) {
    throw new OrderError("INVALID_TENDER", 400);
  }
  let sum = 0;
  const normalized: TenderLine[] = [];
  for (const line of tenders) {
    if (!isTenderKind(line?.kind) || !Number.isSafeInteger(line.amountMinor) || line.amountMinor <= 0) {
      throw new OrderError("INVALID_TENDER", 400);
    }
    if (line.kind === "card") {
      if (!isCardLast4(line.cardLast4)) throw new OrderError("INVALID_TENDER", 400);
    } else if (line.cardLast4 !== undefined) {
      throw new OrderError("INVALID_TENDER", 400);
    }
    sum += line.amountMinor;
    normalized.push(line.kind === "card" ? { kind: line.kind, amountMinor: line.amountMinor, cardLast4: line.cardLast4 } : { kind: line.kind, amountMinor: line.amountMinor });
  }
  if (tenders.some((line) => line?.kind === "sadad_app") && tenders.length > 1) {
    throw new OrderError("INVALID_TENDER", 400);
  }
  if (sum !== totalMinor) throw new OrderError("INVALID_TENDER", 400);
  return normalized;
}

/** One owner for payment_method summary from lines. Zero-due settles as cash. */
export function paymentMethodFromTenders(tenders: TenderLine[]): CounterPaymentMethod {
  if (tenders.length === 0) return "cash";
  if (tenders.length === 1) return tenders[0].kind;
  return "split";
}

/** All-cash / all-card / Sadad shortcuts for UI — still validated on settle. */
export function singleTender(kind: TenderKind, totalMinor: number, cardLast4?: string): TenderLine[] {
  if (totalMinor === 0) return validateTenders([], 0);
  return validateTenders(
    kind === "card" ? [{ kind, amountMinor: totalMinor, cardLast4 }] : [{ kind, amountMinor: totalMinor }],
    totalMinor,
  );
}

/**
 * Tender lines for a chosen counter mode, or null while the choice is
 * incomplete. One owner for the collect and correction panels, which used
 * to build the same lines twice. Card modes need the card's last 4 digits.
 * Split modes read their portions from `splitInput`; other modes ignore it.
 */
export function tendersForMode(
  mode: CounterPaymentMethod,
  cardLast4: string,
  totalMinor: number,
  splitInput?: SplitTenderInput,
): TenderLine[] | null {
  if (mode === "cash") return singleTender("cash", totalMinor);
  if (mode === "sadad_app") return singleTender("sadad_app", totalMinor);
  if (mode === "card") {
    if (!isCardLast4(cardLast4)) return null;
    return singleTender("card", totalMinor, cardLast4);
  }
  if (!splitInput) return null;
  return splitTenders(splitInput, totalMinor);
}

/** Keep only digits, at most 4, while typing the card's last 4 digits. */
export function sanitizeCardLast4Input(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, 4);
}

/** CSV / ops export payment cell — one owner for staff vs pickup wording. */
export function ordersExportPaymentLabel(row: {
  paidAt: string | null;
  paymentMethod: string;
}): string {
  if (row.paidAt) {
    if (row.paymentMethod === "cash") return "Cash";
    if (row.paymentMethod === "card") return "Card";
    if (row.paymentMethod === "split") return "Split";
    if (row.paymentMethod === "sadad_app") return "Sadad Payment";
    return "Paid";
  }
  if (row.paymentMethod === COUNTER_PENDING) return "Pay at counter";
  if (row.paymentMethod === "pay_at_pickup") return "Pay at pickup";
  return "Unpaid";
}

export type SplitPortionReason = "empty" | "invalid" | "too_small" | "too_large";

export type SplitPortionParse =
  | { ok: true; firstMinor: number; secondMinor: number }
  | { ok: false; reason: SplitPortionReason };

/** One portion of a split payment: cash or card. Sadad never splits. */
export type SplitPortionKind = "cash" | "card";

/**
 * Everything a split needs: the typed first portion's amount, the method of
 * each portion in portion order, and the last 4 digits of each card portion
 * (one card can be used for both portions; staff enter its digits twice).
 */
export type SplitTenderInput = {
  portionMajor: string;
  firstKind: SplitPortionKind;
  secondKind: SplitPortionKind;
  firstLast4: string;
  secondLast4: string;
};

type MajorMoneyParse = { ok: true; minor: number } | { ok: false; reason: "empty" | "invalid" };

/** Single owner for parsing non-negative major QAR text (up to 2 decimals) into integer minor units. */
function parseMajorMoney(raw: string): MajorMoneyParse {
  const value = raw.trim();
  if (!value) return { ok: false, reason: "empty" };
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return { ok: false, reason: "invalid" };
  const minor = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(minor)) return { ok: false, reason: "invalid" };
  return { ok: true, minor };
}

/**
 * Parse a staff-entered split portion (major QAR). The first portion is the
 * typed amount and must be a positive amount strictly less than the order
 * total; the second portion takes the rest.
 */
export function parseSplitPortionMajor(raw: string, totalMinor: number): SplitPortionParse {
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) return { ok: false, reason: "invalid" };
  const parsed = parseMajorMoney(raw);
  if (!parsed.ok) return parsed;
  if (parsed.minor <= 0) return { ok: false, reason: "too_small" };
  if (parsed.minor >= totalMinor) return { ok: false, reason: "too_large" };
  return { ok: true, firstMinor: parsed.minor, secondMinor: totalMinor - parsed.minor };
}

/** One split portion as a tender line, or null while its last 4 digits are missing. */
function splitPortionLine(kind: SplitPortionKind, amountMinor: number, last4: string): TenderLine | null {
  if (kind === "card") return isCardLast4(last4) ? { kind, amountMinor, cardLast4: last4 } : null;
  return { kind, amountMinor };
}

/**
 * Tender lines for a split, in portion order, or null while the choice is
 * incomplete. Same-kind pairs are allowed; each card portion carries its own
 * last 4 digits. The server re-validates the lines on settle.
 */
export function splitTenders(input: SplitTenderInput, totalMinor: number): TenderLine[] | null {
  const parsed = parseSplitPortionMajor(input.portionMajor, totalMinor);
  if (!parsed.ok) return null;
  const first = splitPortionLine(input.firstKind, parsed.firstMinor, input.firstLast4);
  const second = splitPortionLine(input.secondKind, parsed.secondMinor, input.secondLast4);
  if (!first || !second) return null;
  return [first, second];
}

export type SplitShareLabels = { firstPercent: string; secondPercent: string };

/**
 * Whole-number percent labels for a split. Display only.
 * Second is the remainder of first, so the pair sums to 100.
 * A portion under half a percent reads as <1% or >99%, never 0% or 100%.
 */
export function formatSplitShares(firstMinor: number, totalMinor: number): SplitShareLabels | null {
  if (!Number.isSafeInteger(firstMinor) || !Number.isSafeInteger(totalMinor)) return null;
  if (firstMinor <= 0 || firstMinor >= totalMinor) return null;
  const first = Math.floor((firstMinor * 100 + Math.floor(totalMinor / 2)) / totalMinor);
  if (first <= 0) return { firstPercent: "<1%", secondPercent: ">99%" };
  if (first >= 100) return { firstPercent: ">99%", secondPercent: "<1%" };
  return { firstPercent: `${first}%`, secondPercent: `${100 - first}%` };
}

/** Keep only digits and at most two decimal places while typing. */
export function sanitizeCashMajorInput(raw: string): string {
  const cleaned = raw.replace(/[^\d.]/g, "");
  const dot = cleaned.indexOf(".");
  if (dot < 0) return cleaned.slice(0, 8);
  return `${cleaned.slice(0, dot)}.${cleaned.slice(dot + 1).replace(/\./g, "").slice(0, 2)}`.slice(0, 11);
}

export type CashReceivedReason = "empty" | "invalid" | "insufficient";

export type CashReceivedParse =
  | { ok: true; receivedMinor: number; changeMinor: number }
  | { ok: false; reason: CashReceivedReason };

/** Parse cash received from the customer and compute integer minor-unit change to return. */
export function parseCashReceivedMajor(raw: string, totalMinor: number): CashReceivedParse {
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) return { ok: false, reason: "invalid" };
  const parsed = parseMajorMoney(raw);
  if (!parsed.ok) return parsed;
  if (parsed.minor < totalMinor) return { ok: false, reason: "insufficient" };
  return { ok: true, receivedMinor: parsed.minor, changeMinor: parsed.minor - totalMinor };
}

export type SplitCashReceivedParses = {
  first: CashReceivedParse | null;
  second: CashReceivedParse | null;
  /** True when every cash portion has received at least its amount. Card portions need nothing. */
  allOk: boolean;
};

/**
 * Cash received and change per split portion. One owner for the rule, used by
 * both the collect and correction panels: a card portion needs nothing, a
 * cash portion needs cash received at least its amount. A portion whose
 * amount is not known yet parses to null and blocks confirmation.
 */
export function splitCashReceivedParses(input: {
  firstReceived: string;
  secondReceived: string;
  firstKind: SplitPortionKind;
  secondKind: SplitPortionKind;
  firstMinor?: number;
  secondMinor?: number;
}): SplitCashReceivedParses {
  const parseFor = (kind: SplitPortionKind, received: string, minor: number | undefined): CashReceivedParse | null =>
    kind === 'cash' && minor != null ? parseCashReceivedMajor(received, minor) : null;
  const first = parseFor(input.firstKind, input.firstReceived, input.firstMinor);
  const second = parseFor(input.secondKind, input.secondReceived, input.secondMinor);
  const allOk =
    (input.firstKind !== 'cash' || Boolean(first?.ok)) &&
    (input.secondKind !== 'cash' || Boolean(second?.ok));
  return { first, second, allOk };
}

export type SplitCashReceivedParses = {
  first: CashReceivedParse | null;
  second: CashReceivedParse | null;
  /** True when every cash portion has received at least its amount. Card portions need nothing. */
  allOk: boolean;
};

/**
 * Cash received and change per split portion. One owner for the rule, used by
 * both the collect and correction panels: a card portion needs nothing, a
 * cash portion needs cash received at least its amount. A portion whose
 * amount is not known yet parses to null and blocks confirmation.
 */
export function splitCashReceivedParses(input: {
  firstReceived: string;
  secondReceived: string;
  firstKind: SplitPortionKind;
  secondKind: SplitPortionKind;
  firstMinor?: number;
  secondMinor?: number;
}): SplitCashReceivedParses {
  const parseFor = (kind: SplitPortionKind, received: string, minor: number | undefined): CashReceivedParse | null =>
    kind === 'cash' && minor != null ? parseCashReceivedMajor(received, minor) : null;
  const first = parseFor(input.firstKind, input.firstReceived, input.firstMinor);
  const second = parseFor(input.secondKind, input.secondReceived, input.secondMinor);
  const allOk =
    (input.firstKind !== 'cash' || Boolean(first?.ok)) &&
    (input.secondKind !== 'cash' || Boolean(second?.ok));
  return { first, second, allOk };
}
