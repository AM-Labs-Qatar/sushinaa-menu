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
  crossShiftCashRefundMinor: number;
  cashBackRefundMinor: number;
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
  tenderBreakdown: TenderBreakdownLine[];
  varianceAlertMinor: number;
};

export type TenderBreakdownLine = {
  key: string;
  label: string;
  labelAr: string;
  amountMinor: number;
  count: number;
  affectsDrawerCash: boolean;
};

export const DEFAULT_VARIANCE_ALERT_MINOR = 2000;

export function exceedsVarianceAlert(
  overShortMinor: number | null | undefined,
  cardOverShortMinor: number | null | undefined,
  thresholdMinor: number,
): boolean {
  const cash = overShortMinor != null && Math.abs(overShortMinor) > thresholdMinor;
  const card = cardOverShortMinor != null && Math.abs(cardOverShortMinor) > thresholdMinor;
  return cash || card;
}

const TENDER_SOURCES = [
  { key: 'cash', label: 'Cash', labelAr: 'نقد', affectsDrawerCash: true },
  { key: 'card', label: 'Card', labelAr: 'بطاقة', affectsDrawerCash: false },
  { key: 'sadad_app', label: 'Sadad POS', labelAr: 'سداد نقطة البيع', affectsDrawerCash: false },
  { key: 'sadad', label: 'Website (Sadad)', labelAr: 'الموقع (سداد)', affectsDrawerCash: false },
  { key: 'pay_at_pickup', label: 'Pay at pickup', labelAr: 'الدفع عند الاستلام', affectsDrawerCash: false },
] as const;

export function tenderBreakdownFromNamed(row: {
  cashMinor?: number;
  cardMinor?: number;
  sadadPosMinor?: number;
  sadadMinor?: number;
  payAtPickupMinor?: number;
  sadadOrderCount?: number;
  payAtPickupCount?: number;
  posOrderCount?: number;
}): TenderBreakdownLine[] {
  const amounts: Record<string, { amountMinor: number; count: number }> = {
    cash: { amountMinor: finiteMinor(row.cashMinor), count: 0 },
    card: { amountMinor: finiteMinor(row.cardMinor), count: 0 },
    sadad_app: { amountMinor: finiteMinor(row.sadadPosMinor), count: 0 },
    sadad: { amountMinor: finiteMinor(row.sadadMinor), count: finiteMinor(row.sadadOrderCount) },
    pay_at_pickup: { amountMinor: finiteMinor(row.payAtPickupMinor), count: finiteMinor(row.payAtPickupCount) },
  };
  return TENDER_SOURCES.map((source) => ({
    ...source,
    amountMinor: amounts[source.key].amountMinor,
    count: amounts[source.key].count,
  }));
}

export function drawerCashMinor(lines: readonly TenderBreakdownLine[]): number {
  return lines.filter((line) => line.affectsDrawerCash).reduce((sum, line) => sum + line.amountMinor, 0);
}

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
  crossShiftCashRefundMinor: number;
  cashBackRefundMinor: number;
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
  crossShiftCashRefundMinor: number;
  cashBackRefundMinor: number;
  totalSalesMinor: number;
  countedCardMinor: number | null;
  cardOverShortMinor: number | null;
  payInMinor: number;
  payOutMinor: number;
  safeDropMinor: number;
  openOrderCount: number;
  unpaidOrderCount: number;
  varianceAlertMinor: number;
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

export type ShiftPaymentAllocation = {
  cashMinor: number;
  cardMinor: number;
  cashCount: number;
  cardCount: number;
  posOrderCount: number;
  sadadPosMinor: number;
  sadadPosCount: number;
  payAtPickupCount: number;
  payAtPickupMinor: number;
  sadadOrderCount: number;
  sadadMinor: number;
  sadadOrders: ShiftSadadOrder[];
  totalSalesMinor: number;
};

/**
 * One owner for shift payment allocation. Cash and card come from tender
 * lines. Sadad POS, website Sadad and pay-at-pickup use the order total.
 * Shift close and the sales report both call this so the figures stay aligned.
 */
export function allocateShiftPayments(
  orders: readonly ShiftOrderFact[],
  tenders: readonly ShiftTenderFact[],
): ShiftPaymentAllocation {
  const orderIds = new Set(orders.map((order) => order.id));
  let cashMinor = 0;
  let cardMinor = 0;
  let cashCount = 0;
  let cardCount = 0;
  for (const tender of tenders) {
    if (!orderIds.has(tender.orderId)) continue;
    if (tender.kind === 'cash') {
      cashMinor += tender.amountMinor;
      cashCount += 1;
    } else if (tender.kind === 'card') {
      cardMinor += tender.amountMinor;
      cardCount += 1;
    }
  }

  let posOrderCount = 0;
  let sadadPosMinor = 0;
  let sadadPosCount = 0;
  let payAtPickupCount = 0;
  let payAtPickupMinor = 0;
  let sadadOrderCount = 0;
  let sadadMinor = 0;
  const sadadOrders: ShiftSadadOrder[] = [];

  for (const order of orders) {
    if (order.paymentMethod === 'cash' || order.paymentMethod === 'card' || order.paymentMethod === 'split') {
      posOrderCount += 1;
    } else if (order.paymentMethod === 'sadad_app') {
      posOrderCount += 1;
      sadadPosCount += 1;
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

  return {
    cashMinor,
    cardMinor,
    cashCount,
    cardCount,
    posOrderCount,
    sadadPosMinor,
    sadadPosCount,
    payAtPickupCount,
    payAtPickupMinor,
    sadadOrderCount,
    sadadMinor,
    sadadOrders,
    totalSalesMinor: cashMinor + cardMinor + sadadPosMinor + payAtPickupMinor + sadadMinor,
  };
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
    crossShiftCashRefundMinor: finiteMinor(row.crossShiftCashRefundMinor),
    cashBackRefundMinor: finiteMinor(row.cashBackRefundMinor),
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
    tenderBreakdown: Array.isArray(row.tenderBreakdown) ? row.tenderBreakdown : tenderBreakdownFromNamed(row),
    varianceAlertMinor: row.varianceAlertMinor == null ? DEFAULT_VARIANCE_ALERT_MINOR : finiteMinor(row.varianceAlertMinor),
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
      crossShiftCashRefundMinor: finiteMinor(shift.crossShiftCashRefundMinor),
      cashBackRefundMinor: finiteMinor(shift.cashBackRefundMinor),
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
    crossShiftCashRefundMinor: finiteMinor(row.crossShiftCashRefundMinor) || breakdown.reduce((sum, item) => sum + item.crossShiftCashRefundMinor, 0),
    cashBackRefundMinor: finiteMinor(row.cashBackRefundMinor) || breakdown.reduce((sum, item) => sum + item.cashBackRefundMinor, 0),
    totalSalesMinor: finiteMinor(row.totalSalesMinor),
    countedCardMinor: row.countedCardMinor == null ? card.countedCardMinor : finiteMinor(row.countedCardMinor),
    cardOverShortMinor: row.cardOverShortMinor == null ? card.cardOverShortMinor : finiteMinor(row.cardOverShortMinor),
    payInMinor: finiteMinor(row.payInMinor) || breakdown.reduce((sum, item) => sum + item.payInMinor, 0),
    payOutMinor: finiteMinor(row.payOutMinor) || breakdown.reduce((sum, item) => sum + item.payOutMinor, 0),
    safeDropMinor: finiteMinor(row.safeDropMinor) || breakdown.reduce((sum, item) => sum + item.safeDropMinor, 0),
    openOrderCount: finiteMinor(row.openOrderCount),
    unpaidOrderCount: finiteMinor(row.unpaidOrderCount),
    varianceAlertMinor: row.varianceAlertMinor == null ? DEFAULT_VARIANCE_ALERT_MINOR : finiteMinor(row.varianceAlertMinor),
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
 *   - settled cash-back adjustments returned this shift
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
  cashBackRefundMinor?: number;
  cashMovements?: readonly ShiftCashMovementLine[];
  varianceAlertMinor?: number;
}): ShiftSummary {
  const allocated = allocateShiftPayments(input.orders, input.tenders);
  const {
    cashMinor, cardMinor, cashCount, cardCount, posOrderCount,
    sadadPosMinor, payAtPickupCount, payAtPickupMinor,
    sadadOrderCount, sadadMinor, sadadOrders, totalSalesMinor,
  } = allocated;

  const refunds = input.refunds ?? [];
  let refundMinor = 0;
  for (const refund of refunds) refundMinor += finiteMinor(refund.totalMinor);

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

  const tenderBreakdown: TenderBreakdownLine[] = TENDER_SOURCES.map((source) => {
    if (source.key === 'cash') return { ...source, amountMinor: cashMinor, count: cashCount };
    if (source.key === 'card') return { ...source, amountMinor: cardMinor, count: cardCount };
    if (source.key === 'sadad_app') return { ...source, amountMinor: sadadPosMinor, count: input.orders.filter((order) => order.paymentMethod === 'sadad_app').length };
    if (source.key === 'sadad') return { ...source, amountMinor: sadadMinor, count: sadadOrderCount };
    return { ...source, amountMinor: payAtPickupMinor, count: payAtPickupCount };
  });
  const drawerCash = drawerCashMinor(tenderBreakdown);

  const crossShiftCashRefundMinor = finiteMinor(input.crossShiftCashRefundMinor);
  const cashBackRefundMinor = finiteMinor(input.cashBackRefundMinor);
  const expectedCashMinor = input.openingFloatMinor + drawerCash - crossShiftCashRefundMinor - cashBackRefundMinor
    + payInMinor - payOutMinor - safeDropMinor;
  const overShortMinor = input.countedCashMinor == null ? null : input.countedCashMinor - expectedCashMinor;
  const countedCardMinor = input.countedCardMinor == null ? null : input.countedCardMinor;
  const cardOverShortMinor = countedCardMinor == null ? null : countedCardMinor - cardMinor;
  const varianceAlertMinor = input.varianceAlertMinor == null ? DEFAULT_VARIANCE_ALERT_MINOR : input.varianceAlertMinor;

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
    crossShiftCashRefundMinor,
    cashBackRefundMinor,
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
    tenderBreakdown,
    varianceAlertMinor,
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
      crossShiftCashRefundMinor: summary.crossShiftCashRefundMinor,
      cashBackRefundMinor: summary.cashBackRefundMinor,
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
    crossShiftCashRefundMinor: breakdown.reduce((sum, row) => sum + row.crossShiftCashRefundMinor, 0),
    cashBackRefundMinor: breakdown.reduce((sum, row) => sum + row.cashBackRefundMinor, 0),
    totalSalesMinor: breakdown.reduce((sum, row) => sum + row.totalSalesMinor, 0),
    ...sumEnteredCard(breakdown),
    payInMinor: breakdown.reduce((sum, row) => sum + row.payInMinor, 0),
    payOutMinor: breakdown.reduce((sum, row) => sum + row.payOutMinor, 0),
    safeDropMinor: breakdown.reduce((sum, row) => sum + row.safeDropMinor, 0),
    openOrderCount: 0,
    unpaidOrderCount: 0,
    varianceAlertMinor: DEFAULT_VARIANCE_ALERT_MINOR,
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
