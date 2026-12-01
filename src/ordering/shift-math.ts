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
 * Pure shift-report calculation. One owner for both the live close-preview and
 * the frozen summary persisted at shift close.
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
  let payAtPickupCount = 0;
  let payAtPickupMinor = 0;
  let sadadOrderCount = 0;
  let sadadMinor = 0;
  const sadadOrders: ShiftSadadOrder[] = [];

  for (const order of input.orders) {
    if (order.paymentMethod === 'cash' || order.paymentMethod === 'card' || order.paymentMethod === 'split') {
      posOrderCount += 1;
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

  const totalSalesMinor = cashMinor + cardMinor + payAtPickupMinor + sadadMinor;
  const expectedCashMinor = input.openingFloatMinor + cashMinor;
  const overShortMinor = input.countedCashMinor == null ? null : input.countedCashMinor - expectedCashMinor;

  return {
    orderCount: input.orders.length,
    posOrderCount,
    cashMinor,
    cardMinor,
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

/** Parse a non-negative QAR major string (e.g. "250" or "250.50") to minor units. */
export function parseShiftMoneyMinor(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [major, frac = ''] = trimmed.split('.');
  const minor = Number(major) * 100 + Number(frac.padEnd(2, '0'));
  return Number.isSafeInteger(minor) && minor >= 0 ? minor : null;
}
