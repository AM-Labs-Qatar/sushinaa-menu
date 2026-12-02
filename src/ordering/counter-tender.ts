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
 * Otherwise 1–2 lines, distinct kinds, each amount > 0, sum === totalMinor.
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
  const seen = new Set<TenderKind>();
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
    if (seen.has(line.kind)) throw new OrderError("INVALID_TENDER", 400);
    seen.add(line.kind);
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
 */
export function tendersForMode(
  mode: CounterPaymentMethod,
  splitMajor: string,
  cardLast4: string,
  totalMinor: number,
  splitSide: SplitSide = "cash",
): TenderLine[] | null {
  if (mode === "cash") return singleTender("cash", totalMinor);
  if (mode === "sadad_app") return singleTender("sadad_app", totalMinor);
  if (mode === "card") {
    if (!isCardLast4(cardLast4)) return null;
    return singleTender("card", totalMinor, cardLast4);
  }
  const parsed = parseSplitPortionMajor(splitMajor, totalMinor, splitSide);
  if (!parsed.ok || !isCardLast4(cardLast4)) return null;
  return [
    { kind: "cash", amountMinor: parsed.cashMinor },
    { kind: "card", amountMinor: parsed.cardMinor, cardLast4 },
  ];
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
  | { ok: true; cashMinor: number; cardMinor: number }
  | { ok: false; reason: SplitPortionReason };

/** Which side of a cash+card split the staff types: cash (card takes the rest) or card (cash takes the rest). */
export type SplitSide = "cash" | "card";

/**
 * Parse a staff-entered split portion (major QAR). The typed side must be a
 * positive amount strictly less than the order total; the other side takes the rest.
 */
export function parseSplitPortionMajor(raw: string, totalMinor: number, side: SplitSide): SplitPortionParse {
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) return { ok: false, reason: "invalid" };
  const value = raw.trim();
  if (!value) return { ok: false, reason: "empty" };
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return { ok: false, reason: "invalid" };
  const portionMinor = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(portionMinor)) return { ok: false, reason: "invalid" };
  if (portionMinor <= 0) return { ok: false, reason: "too_small" };
  if (portionMinor >= totalMinor) return { ok: false, reason: "too_large" };
  return side === "cash"
    ? { ok: true, cashMinor: portionMinor, cardMinor: totalMinor - portionMinor }
    : { ok: true, cashMinor: totalMinor - portionMinor, cardMinor: portionMinor };
}

/** Cash side is the typed portion: the original split behaviour. */
export function parseSplitCashMajor(raw: string, totalMinor: number): SplitPortionParse {
  return parseSplitPortionMajor(raw, totalMinor, "cash");
}

export type SplitShareLabels = { cashPercent: string; cardPercent: string };

/**
 * Whole-number percent labels for a cash+card split. Display only.
 * Card is the remainder of cash, so the pair sums to 100.
 * A portion under half a percent reads as <1% or >99%, never 0% or 100%.
 */
export function formatSplitShares(cashMinor: number, totalMinor: number): SplitShareLabels | null {
  if (!Number.isSafeInteger(cashMinor) || !Number.isSafeInteger(totalMinor)) return null;
  if (cashMinor <= 0 || cashMinor >= totalMinor) return null;
  const cash = Math.floor((cashMinor * 100 + Math.floor(totalMinor / 2)) / totalMinor);
  if (cash <= 0) return { cashPercent: "<1%", cardPercent: ">99%" };
  if (cash >= 100) return { cashPercent: ">99%", cardPercent: "<1%" };
  return { cashPercent: `${cash}%`, cardPercent: `${100 - cash}%` };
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
  const value = raw.trim();
  if (!value) return { ok: false, reason: "empty" };
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return { ok: false, reason: "invalid" };
  const receivedMinor = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(receivedMinor)) return { ok: false, reason: "invalid" };
  if (receivedMinor < totalMinor) return { ok: false, reason: "insufficient" };
  return { ok: true, receivedMinor, changeMinor: receivedMinor - totalMinor };
}

export const QAR_CASH_NOTES_MINOR = [1000, 5000, 10000, 20000, 50000] as const;

/** Up to 3 standard QAR banknotes strictly above `totalMinor` for one-tap tender entry. */
export function cashNoteSuggestions(totalMinor: number): number[] {
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) return [];
  return QAR_CASH_NOTES_MINOR.filter((note) => note > totalMinor).slice(0, 3);
}
