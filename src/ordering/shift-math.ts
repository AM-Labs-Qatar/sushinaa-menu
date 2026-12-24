export type ShiftSadadOrder = {
  orderId: string;
  orderNumber: number | null;
  totalMinor: number;
  paidAt: string;
  reference: string | null;
};

/** QAR note and coin faces counted at open and close. Values are major units. */
export const QAR_DENOMINATIONS = [500, 200, 100, 50, 10, 5, 1] as const;
export type QarDenomination = (typeof QAR_DENOMINATIONS)[number];
export type DenominationBreakdown = Record<`${QarDenomination}`, number>;

export function emptyDenominationBreakdown(): DenominationBreakdown {
  return { '500': 0, '200': 0, '100': 0, '50': 0, '10': 0, '5': 0, '1': 0 };
}

export function denominationTotalMinor(breakdown: DenominationBreakdown): number {
  let total = 0;
  for (const face of QAR_DENOMINATIONS) {
    total += breakdown[`${face}`] * face * 100;
  }
  return total;
}

/** Parse a stored or submitted breakdown. Unknown keys and non-integers fail. */
export function parseDenominationBreakdown(raw: unknown): DenominationBreakdown | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const allowed = new Set(QAR_DENOMINATIONS.map((face) => `${face}`));
  for (const key of Object.keys(row)) {
    if (!allowed.has(key)) return null;
  }
  const out = emptyDenominationBreakdown();
  for (const face of QAR_DENOMINATIONS) {
    const key = `${face}` as `${QarDenomination}`;
    const qty = row[key];
    if (qty == null) continue;
    if (!Number.isSafeInteger(qty) || (qty as number) < 0) return null;
    out[key] = qty as number;
  }
  return out;
}

export type ShiftCashMovementKind = 'pay_in' | 'pay_out' | 'safe_drop';

export type ShiftCashMovementLine = {
  id: string;
  kind: ShiftCashMovementKind;
  amountMinor: number;
  reason: string;
  createdBy: string;
  createdAt: string;
  voidedAt: string | null;
  voidedBy: string | null;
};

export type ShiftSummary = {
  orderCount: number;
  posOrderCount: number;
  cashMinor: number;
  cardMinor: number;
  sadadPosMinor: number;
  payAtPickupCount: number;
  payAtPickupMinor: number;
  sadadOrderCount: number;
  sadadMinor: number;
  sadadOrders: ShiftSadadOrder[];
  refundCount: number;
  refundMinor: number;
  totalSalesMinor: number;
  openingFloatMinor: number;
  expectedCashMinor: number;
  countedCashMinor: number | null;
  overShortMinor: number | null;
  countedCardMinor: number | null;
  cardOverShortMinor: number | null;
  countedDenominations: DenominationBreakdown | null;
  openingFloatDenominations: DenominationBreakdown | null;
  payInMinor: number;
  payOutMinor: number;
  safeDropMinor: number;
  cashMovements: ShiftCashMovementLine[];
};

/** One closed shift's frozen figures, embedded in a day-close consolidation. */
export type DayShiftBreakdown = {
  id: string;
  openedBy: string;
  closedBy: string | null;
  openedAt: string;
  closedAt: string | null;
  openingFloatMinor: number;
  countedCashMinor: number | null;
  overShortMinor: number | null;
  countedCardMinor: number | null;
  cardOverShortMinor: number | null;
  countedDenominations: DenominationBreakdown | null;
  openingFloatDenominations: DenominationBreakdown | null;
  orderCount: number;
  cashMinor: number;
  cardMinor: number;
  sadadPosMinor: number;
  sadadMinor: number;
  payAtPickupMinor: number;
  refundCount: number;
  refundMinor: number;
  totalSalesMinor: number;
  payInMinor: number;
  payOutMinor: number;
  safeDropMinor: number;
};

export type DaySummary = {
  shiftCount: number;
  shifts: DayShiftBreakdown[];
  orderCount: number;
  cashMinor: number;
  cardMinor: number;
  sadadPosMinor: number;
  sadadMinor: number;
  payAtPickupMinor: number;
  refundCount: number;
  refundMinor: number;
  totalSalesMinor: number;
  countedCardMinor: number | null;
  cardOverShortMinor: number | null;
  payInMinor: number;
  payOutMinor: number;
  safeDropMinor: number;
  openOrderCount: number;
  unpaidOrderCount: number;
};

export type ShiftOrderFact = {
  id: string;
  orderNumber: number | null;
  paymentMethod: string;
  totalMinor: number;
  paidAt: string;
  sadadReference: string | null;
};

export type ShiftTenderFact = {
  orderId: string;
  kind: 'cash' | 'card';
  amountMinor: number;
};

function finiteMinor(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Old closed-shift JSON omitted refund fields; treat those as zero, never NaN. */
export function normalizeShiftSummary(raw: unknown): ShiftSummary {
  const row = raw && typeof raw === 'object' ? raw as Partial<ShiftSummary> : {};
  return {
    orderCount: finiteMinor(row.orderCount),
    posOrderCount: finiteMinor(row.posOrderCount),
    cashMinor: finiteMinor(row.cashMinor),
    cardMinor: finiteMinor(row.cardMinor),
    sadadPosMinor: finiteMinor(row.sadadPosMinor),
    payAtPickupCount: finiteMinor(row.payAtPickupCount),
    payAtPickupMinor: finiteMinor(row.payAtPickupMinor),
    sadadOrderCount: finiteMinor(row.sadadOrderCount),
    sadadMinor: finiteMinor(row.sadadMinor),
    sadadOrders: Array.isArray(row.sadadOrders) ? row.sadadOrders : [],
    refundCount: finiteMinor(row.refundCount),
    refundMinor: finiteMinor(row.refundMinor),
    totalSalesMinor: finiteMinor(row.totalSalesMinor),
    openingFloatMinor: finiteMinor(row.openingFloatMinor),
    expectedCashMinor: finiteMinor(row.expectedCashMinor),
    countedCashMinor: row.countedCashMinor == null ? null : finiteMinor(row.countedCashMinor),
    overShortMinor: row.overShortMinor == null ? null : finiteMinor(row.overShortMinor),
    countedCardMinor: row.countedCardMinor == null ? null : finiteMinor(row.countedCardMinor),
    cardOverShortMinor: row.cardOverShortMinor == null ? null : finiteMinor(row.cardOverShortMinor),
    countedDenominations: parseDenominationBreakdown(row.countedDenominations),
    openingFloatDenominations: parseDenominationBreakdown(row.openingFloatDenominations),
    payInMinor: finiteMinor(row.payInMinor),
    payOutMinor: finiteMinor(row.payOutMinor),
    safeDropMinor: finiteMinor(row.safeDropMinor),
    cashMovements: Array.isArray(row.cashMovements) ? row.cashMovements : [],
  };
}

function sumEnteredCard(
  rows: readonly { countedCardMinor: number | null; cardOverShortMinor: number | null }[],
): { countedCardMinor: number | null; cardOverShortMinor: number | null } {
  const entered = rows.filter((row) => row.countedCardMinor != null);
  if (entered.length === 0) return { countedCardMinor: null, cardOverShortMinor: null };
  return {
    countedCardMinor: entered.reduce((sum, row) => sum + (row.countedCardMinor ?? 0), 0),
    cardOverShortMinor: entered.reduce((sum, row) => sum + (row.cardOverShortMinor ?? 0), 0),
  };
}

/** Old day-close JSON omitted card-count and refund fields. */
export function normalizeDaySummary(raw: unknown): DaySummary {
  const row = raw && typeof raw === 'object' ? raw as Partial<DaySummary> : {};
  const shifts = Array.isArray(row.shifts) ? row.shifts : [];
  const breakdown: DayShiftBreakdown[] = shifts.map((shift) => {
    const summary = normalizeShiftSummary(shift);
    return {
      id: String(shift.id ?? ''),
      openedBy: String(shift.openedBy ?? ''),
      closedBy: shift.closedBy == null ? null : String(shift.closedBy),
      openedAt: String(shift.openedAt ?? ''),
      closedAt: shift.closedAt == null ? null : String(shift.closedAt),
      openingFloatMinor: finiteMinor(shift.openingFloatMinor),
      countedCashMinor: shift.countedCashMinor == null ? null : finiteMinor(shift.countedCashMinor),
      overShortMinor: shift.overShortMinor == null ? summary.overShortMinor : finiteMinor(shift.overShortMinor),
      countedCardMinor: shift.countedCardMinor == null ? summary.countedCardMinor : finiteMinor(shift.countedCardMinor),
      cardOverShortMinor: shift.cardOverShortMinor == null ? summary.cardOverShortMinor : finiteMinor(shift.cardOverShortMinor),
      countedDenominations: parseDenominationBreakdown(shift.countedDenominations) ?? summary.countedDenominations,
      openingFloatDenominations: parseDenominationBreakdown(shift.openingFloatDenominations) ?? summary.openingFloatDenominations,
      orderCount: finiteMinor(shift.orderCount),
      cashMinor: finiteMinor(shift.cashMinor),
      cardMinor: finiteMinor(shift.cardMinor),
      sadadPosMinor: finiteMinor(shift.sadadPosMinor),
      sadadMinor: finiteMinor(shift.sadadMinor),
      payAtPickupMinor: finiteMinor(shift.payAtPickupMinor),
      refundCount: finiteMinor(shift.refundCount),
      refundMinor: finiteMinor(shift.refundMinor),
      totalSalesMinor: finiteMinor(shift.totalSalesMinor),
      payInMinor: finiteMinor(shift.payInMinor),
      payOutMinor: finiteMinor(shift.payOutMinor),
      safeDropMinor: finiteMinor(shift.safeDropMinor),
    };
  });
  const card = sumEnteredCard(breakdown);
  return {
    shiftCount: finiteMinor(row.shiftCount) || breakdown.length,
    shifts: breakdown,
    orderCount: finiteMinor(row.orderCount),
    cashMinor: finiteMinor(row.cashMinor),
    cardMinor: finiteMinor(row.cardMinor),
    sadadPosMinor: finiteMinor(row.sadadPosMinor),
    sadadMinor: finiteMinor(row.sadadMinor),
    payAtPickupMinor: finiteMinor(row.payAtPickupMinor),
    refundCount: finiteMinor(row.refundCount),
    refundMinor: finiteMinor(row.refundMinor),
    totalSalesMinor: finiteMinor(row.totalSalesMinor),
    countedCardMinor: row.countedCardMinor == null ? card.countedCardMinor : finiteMinor(row.countedCardMinor),
    cardOverShortMinor: row.cardOverShortMinor == null ? card.cardOverShortMinor : finiteMinor(row.cardOverShortMinor),
    payInMinor: finiteMinor(row.payInMinor) || breakdown.reduce((sum, item) => sum + item.payInMinor, 0),
    payOutMinor: finiteMinor(row.payOutMinor) || breakdown.reduce((sum, item) => sum + item.payOutMinor, 0),
    safeDropMinor: finiteMinor(row.safeDropMinor) || breakdown.reduce((sum, item) => sum + item.safeDropMinor, 0),
    openOrderCount: finiteMinor(row.openOrderCount),
    unpaidOrderCount: finiteMinor(row.unpaidOrderCount),
  };
}

/**
 * Pure shift-report calculation computed and persisted when a shift closes
 * (never exposed before close so drawer counts stay blind).
 *
 * - Cash and card totals come from tender lines (`order_tenders`).
 * - `pay_at_pickup` (if any legacy/test orders exist) is its own line, excluded
 *   from expected cash.
 * - Online website orders (`sadad`) are a separate section with their provider
 *   reference and excluded from expected cash.
 * - Expected cash = opening float + cash tenders - cash handed back this shift
 *   for orders paid before it opened (their cash sits in an earlier drawer)
 *   + pay-ins - pay-outs - safe drops.
 * - Over / short = counted cash - expected cash.
 */
export function computeShiftSummary(input: {
  openingFloatMinor: number;
  countedCashMinor: number | null;
  countedCardMinor?: number | null;
  countedDenominations?: DenominationBreakdown | null;
  openingFloatDenominations?: DenominationBreakdown | null;
  orders: readonly ShiftOrderFact[];
  tenders: readonly ShiftTenderFact[];
  refunds?: readonly { totalMinor: number }[];
  crossShiftCashRefundMinor?: number;
  cashMovements?: readonly ShiftCashMovementLine[];
}): ShiftSummary {
  const orderIds = new Set(input.orders.map((order) => order.id));
  let cashMinor = 0;
  let cardMinor = 0;
  for (const tender of input.tenders) {
    if (!orderIds.has(tender.orderId)) continue;
    if (tender.kind === 'cash') cashMinor += tender.amountMinor;
    else if (tender.kind === 'card') cardMinor += tender.amountMinor;
  }

  let posOrderCount = 0;
  let sadadPosMinor = 0;
  let payAtPickupCount = 0;
  let payAtPickupMinor = 0;
  let sadadOrderCount = 0;
  let sadadMinor = 0;
  const sadadOrders: ShiftSadadOrder[] = [];

  for (const order of input.orders) {
    if (order.paymentMethod === 'cash' || order.paymentMethod === 'card' || order.paymentMethod === 'split') {
      posOrderCount += 1;
    } else if (order.paymentMethod === 'sadad_app') {
      posOrderCount += 1;
      sadadPosMinor += order.totalMinor;
    } else if (order.paymentMethod === 'pay_at_pickup') {
      payAtPickupCount += 1;
      payAtPickupMinor += order.totalMinor;
    } else if (order.paymentMethod === 'sadad') {
      sadadOrderCount += 1;
      sadadMinor += order.totalMinor;
      sadadOrders.push({
        orderId: order.id,
        orderNumber: order.orderNumber,
        totalMinor: order.totalMinor,
        paidAt: order.paidAt,
        reference: order.sadadReference,
      });
    }
  }

  const refunds = input.refunds ?? [];
  let refundMinor = 0;
  for (const refund of refunds) refundMinor += finiteMinor(refund.totalMinor);

  const totalSalesMinor = cashMinor + cardMinor + sadadPosMinor + payAtPickupMinor + sadadMinor;
  const cashMovements = [...(input.cashMovements ?? [])];
  let payInMinor = 0;
  let payOutMinor = 0;
  let safeDropMinor = 0;
  for (const movement of cashMovements) {
    if (movement.voidedAt) continue;
    if (movement.kind === 'pay_in') payInMinor += movement.amountMinor;
    else if (movement.kind === 'pay_out') payOutMinor += movement.amountMinor;
    else if (movement.kind === 'safe_drop') safeDropMinor += movement.amountMinor;
  }

  const expectedCashMinor = input.openingFloatMinor + cashMinor - finiteMinor(input.crossShiftCashRefundMinor)
    + payInMinor - payOutMinor - safeDropMinor;
  const overShortMinor = input.countedCashMinor == null ? null : input.countedCashMinor - expectedCashMinor;
  const countedCardMinor = input.countedCardMinor == null ? null : input.countedCardMinor;
  const cardOverShortMinor = countedCardMinor == null ? null : countedCardMinor - cardMinor;

  return {
    orderCount: input.orders.length,
    posOrderCount,
    cashMinor,
    cardMinor,
    sadadPosMinor,
    payAtPickupCount,
    payAtPickupMinor,
    sadadOrderCount,
    sadadMinor,
    sadadOrders,
    refundCount: refunds.length,
    refundMinor,
    totalSalesMinor,
    openingFloatMinor: input.openingFloatMinor,
    expectedCashMinor,
    countedCashMinor: input.countedCashMinor,
    overShortMinor,
    countedCardMinor,
    cardOverShortMinor,
    countedDenominations: input.countedDenominations ?? null,
    openingFloatDenominations: input.openingFloatDenominations ?? null,
    payInMinor,
    payOutMinor,
    safeDropMinor,
    cashMovements,
  };
}

/** Consolidate frozen shift summaries into a Final Day Closing Report. */
export function computeDaySummary(
  shifts: readonly {
    id: string;
    openedBy: string;
    closedBy: string | null;
    openedAt: string;
    closedAt: string | null;
    openingFloatMinor: number;
    countedCashMinor: number | null;
    summary: ShiftSummary;
  }[],
): DaySummary {
  const breakdown: DayShiftBreakdown[] = shifts.map((shift) => {
    const summary = normalizeShiftSummary(shift.summary);
    return {
      id: shift.id,
      openedBy: shift.openedBy,
      closedBy: shift.closedBy,
      openedAt: shift.openedAt,
      closedAt: shift.closedAt,
      openingFloatMinor: shift.openingFloatMinor,
      countedCashMinor: shift.countedCashMinor,
      overShortMinor: summary.overShortMinor,
      countedCardMinor: summary.countedCardMinor,
      cardOverShortMinor: summary.cardOverShortMinor,
      countedDenominations: summary.countedDenominations,
      openingFloatDenominations: summary.openingFloatDenominations,
      orderCount: summary.orderCount,
      cashMinor: summary.cashMinor,
      cardMinor: summary.cardMinor,
      sadadPosMinor: summary.sadadPosMinor,
      sadadMinor: summary.sadadMinor,
      payAtPickupMinor: summary.payAtPickupMinor,
      refundCount: summary.refundCount,
      refundMinor: summary.refundMinor,
      totalSalesMinor: summary.totalSalesMinor,
      payInMinor: summary.payInMinor,
      payOutMinor: summary.payOutMinor,
      safeDropMinor: summary.safeDropMinor,
    };
  });

  return {
    shiftCount: breakdown.length,
    shifts: breakdown,
    orderCount: breakdown.reduce((sum, row) => sum + row.orderCount, 0),
    cashMinor: breakdown.reduce((sum, row) => sum + row.cashMinor, 0),
    cardMinor: breakdown.reduce((sum, row) => sum + row.cardMinor, 0),
    sadadPosMinor: breakdown.reduce((sum, row) => sum + row.sadadPosMinor, 0),
    sadadMinor: breakdown.reduce((sum, row) => sum + row.sadadMinor, 0),
    payAtPickupMinor: breakdown.reduce((sum, row) => sum + row.payAtPickupMinor, 0),
    refundCount: breakdown.reduce((sum, row) => sum + row.refundCount, 0),
    refundMinor: breakdown.reduce((sum, row) => sum + row.refundMinor, 0),
    totalSalesMinor: breakdown.reduce((sum, row) => sum + row.totalSalesMinor, 0),
    ...sumEnteredCard(breakdown),
    payInMinor: breakdown.reduce((sum, row) => sum + row.payInMinor, 0),
    payOutMinor: breakdown.reduce((sum, row) => sum + row.payOutMinor, 0),
    safeDropMinor: breakdown.reduce((sum, row) => sum + row.safeDropMinor, 0),
    openOrderCount: 0,
    unpaidOrderCount: 0,
  };
}

export const BUSINESS_DAY_CUTOFF_HOUR = 6;

/**
 * Operating business date in Qatar (`YYYY-MM-DD`), rolling at 06:00 AM Qatar
 * so late-night service past midnight stays on the business day it opened.
 */
export function qatarBusinessDate(at: Date | string | number): string {
  const shifted = new Date(new Date(at).getTime() - BUSINESS_DAY_CUTOFF_HOUR * 3_600_000);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Qatar',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(shifted);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

/** Parse a non-negative QAR major string (e.g. "250" or "250.50") to minor units. */
export function parseShiftMoneyMinor(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [major, frac = ''] = trimmed.split('.');
  const minor = Number(major) * 100 + Number(frac.padEnd(2, '0'));
  return Number.isSafeInteger(minor) && minor >= 0 ? minor : null;
}
