export type ShiftSadadOrder = {
  orderId: string;
  orderNumber: number | null;
  totalMinor: number;
  paidAt: string;
  reference: string | null;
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
  orderCount: number;
  cashMinor: number;
  cardMinor: number;
  sadadPosMinor: number;
  sadadMinor: number;
  payAtPickupMinor: number;
  refundCount: number;
  refundMinor: number;
  totalSalesMinor: number;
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
 *   for orders paid before it opened (their cash sits in an earlier drawer).
 * - Over / short = counted cash - expected cash.
 */
export function computeShiftSummary(input: {
  openingFloatMinor: number;
  countedCashMinor: number | null;
  orders: readonly ShiftOrderFact[];
  tenders: readonly ShiftTenderFact[];
  refunds?: readonly { totalMinor: number }[];
  crossShiftCashRefundMinor?: number;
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
  const expectedCashMinor = input.openingFloatMinor + cashMinor - finiteMinor(input.crossShiftCashRefundMinor);
  const overShortMinor = input.countedCashMinor == null ? null : input.countedCashMinor - expectedCashMinor;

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
      orderCount: summary.orderCount,
      cashMinor: summary.cashMinor,
      cardMinor: summary.cardMinor,
      sadadPosMinor: summary.sadadPosMinor,
      sadadMinor: summary.sadadMinor,
      payAtPickupMinor: summary.payAtPickupMinor,
      refundCount: summary.refundCount,
      refundMinor: summary.refundMinor,
      totalSalesMinor: summary.totalSalesMinor,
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
