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
  totalSalesMinor: number;
  openingFloatMinor: number;
  expectedCashMinor: number;
  countedCashMinor: number | null;
  overShortMinor: number | null;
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

/**
 * Pure shift-report calculation computed and persisted when a shift closes
 * (never exposed before close so drawer counts stay blind).
 *
 * - Cash and card totals come from tender lines (`order_tenders`).
 * - `pay_at_pickup` (if any legacy/test orders exist) is its own line, excluded
 *   from expected cash.
 * - Online website orders (`sadad`) are a separate section with their provider
 *   reference and excluded from expected cash.
 * - Expected cash = opening float + cash tenders.
 * - Over / short = counted cash - expected cash.
 */
export function computeShiftSummary(input: {
  openingFloatMinor: number;
  countedCashMinor: number | null;
  orders: readonly ShiftOrderFact[];
  tenders: readonly ShiftTenderFact[];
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

  const totalSalesMinor = cashMinor + cardMinor + sadadPosMinor + payAtPickupMinor + sadadMinor;
  const expectedCashMinor = input.openingFloatMinor + cashMinor;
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
    totalSalesMinor,
    openingFloatMinor: input.openingFloatMinor,
    expectedCashMinor,
    countedCashMinor: input.countedCashMinor,
    overShortMinor,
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
