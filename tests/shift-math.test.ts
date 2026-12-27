import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CashierOutReport } from "../src/components/order/CashierOutReport";
import { DayClosingReport } from "../src/components/order/DayClosingReport";
import assert from "node:assert/strict";
import {
  computeDaySummary,
  computeShiftSummary,
  denominationTotalMinor,
  emptyDenominationBreakdown,
  normalizeDaySummary,
  normalizeShiftSummary,
  parseDenominationBreakdown,
  parseShiftMoneyMinor,
  qatarBusinessDate,
  exceedsVarianceAlert,
  drawerCashMinor,
} from "../src/ordering/shift-math";

test("computeShiftSummary separates cash, card, split tenders, POS Sadad, Sadad website, and refunds", () => {
  const summary = computeShiftSummary({
    openingFloatMinor: 50000, // 500.00 QAR
    countedCashMinor: 58500, // 585.00 QAR (over by 15.00)
    orders: [
      {
        id: "o1",
        orderNumber: 1,
        paymentMethod: "cash",
        totalMinor: 4000,
        paidAt: "2026-10-23T12:00:00Z",
        sadadReference: null,
      },
      {
        id: "o2",
        orderNumber: 2,
        paymentMethod: "card",
        totalMinor: 6000,
        paidAt: "2026-10-23T12:05:00Z",
        sadadReference: null,
      },
      {
        id: "o3",
        orderNumber: 3,
        paymentMethod: "split",
        totalMinor: 5000,
        paidAt: "2026-10-23T12:10:00Z",
        sadadReference: null,
      },
      {
        id: "o4",
        orderNumber: 4,
        paymentMethod: "sadad",
        totalMinor: 9000,
        paidAt: "2026-10-23T12:15:00Z",
        sadadReference: "TXN-999",
      },
      {
        id: "o5",
        orderNumber: 5,
        paymentMethod: "sadad_app",
        totalMinor: 3500,
        paidAt: "2026-10-23T12:20:00Z",
        sadadReference: null,
      },
    ],
    tenders: [
      { orderId: "o1", kind: "cash", amountMinor: 4000 },
      { orderId: "o2", kind: "card", amountMinor: 6000 },
      { orderId: "o3", kind: "cash", amountMinor: 3000 },
      { orderId: "o3", kind: "card", amountMinor: 2000 },
    ],
    refunds: [{ totalMinor: 4000 }],
  });

  assert.equal(summary.orderCount, 5);
  assert.equal(summary.posOrderCount, 4);
  assert.equal(summary.cashMinor, 7000);
  assert.equal(summary.cardMinor, 8000);
  assert.equal(summary.sadadPosMinor, 3500);
  assert.equal(summary.sadadOrderCount, 1);
  assert.equal(summary.sadadMinor, 9000);
  assert.equal(summary.sadadOrders[0].reference, "TXN-999");
  assert.equal(summary.refundCount, 1);
  assert.equal(summary.refundMinor, 4000);
  assert.equal(summary.totalSalesMinor, 27500);
  assert.equal(summary.expectedCashMinor, 57000);
  assert.equal(summary.overShortMinor, 1500);
});

test("computeDaySummary consolidates per-shift totals for the Final Day Closing Report", () => {
  const day = computeDaySummary([
    {
      id: "SH-1",
      openedBy: "a",
      closedBy: "a",
      openedAt: "2026-10-23T08:00:00Z",
      closedAt: "2026-10-23T12:00:00Z",
      openingFloatMinor: 10000,
      countedCashMinor: 14000,
      summary: computeShiftSummary({
        openingFloatMinor: 10000,
        countedCashMinor: 14000,
        orders: [
          {
            id: "o1",
            orderNumber: 1,
            paymentMethod: "cash",
            totalMinor: 4000,
            paidAt: "2026-10-23T09:00:00Z",
            sadadReference: null,
          },
        ],
        tenders: [{ orderId: "o1", kind: "cash", amountMinor: 4000 }],
        refunds: [{ totalMinor: 1000 }],
      }),
    },
    {
      id: "SH-2",
      openedBy: "b",
      closedBy: "b",
      openedAt: "2026-10-23T12:30:00Z",
      closedAt: "2026-10-23T18:00:00Z",
      openingFloatMinor: 14000,
      countedCashMinor: 14000,
      summary: computeShiftSummary({
        openingFloatMinor: 14000,
        countedCashMinor: 14000,
        orders: [
          {
            id: "o2",
            orderNumber: 2,
            paymentMethod: "card",
            totalMinor: 6000,
            paidAt: "2026-10-23T13:00:00Z",
            sadadReference: null,
          },
        ],
        tenders: [{ orderId: "o2", kind: "card", amountMinor: 6000 }],
      }),
    },
  ]);
  assert.equal(day.shiftCount, 2);
  assert.equal(day.orderCount, 2);
  assert.equal(day.cashMinor, 4000);
  assert.equal(day.cardMinor, 6000);
  assert.equal(day.refundCount, 1);
  assert.equal(day.refundMinor, 1000);
  assert.equal(day.totalSalesMinor, 10000);
  assert.equal(day.shifts[0].id, "SH-1");
  assert.equal(day.shifts[1].closedBy, "b");
});

test("legacy shift summaries missing refund fields normalize to zero", () => {
  const legacy = normalizeShiftSummary({
    orderCount: 1,
    cashMinor: 4000,
    cardMinor: 0,
    totalSalesMinor: 4000,
    openingFloatMinor: 10000,
    expectedCashMinor: 14000,
    countedCashMinor: 14000,
    overShortMinor: 0,
  });
  assert.equal(legacy.refundCount, 0);
  assert.equal(legacy.refundMinor, 0);
  const day = computeDaySummary([
    {
      id: "SH-legacy",
      openedBy: "a",
      closedBy: "a",
      openedAt: "2026-10-23T08:00:00Z",
      closedAt: "2026-10-23T12:00:00Z",
      openingFloatMinor: 10000,
      countedCashMinor: 14000,
      summary: legacy,
    },
  ]);
  assert.equal(day.refundCount, 0);
  assert.equal(day.refundMinor, 0);
  assert.equal(Number.isNaN(day.refundMinor), false);
});

test("parseShiftMoneyMinor parses valid non-negative QAR strings and rejects invalid input", () => {
  assert.equal(parseShiftMoneyMinor("0"), 0);
  assert.equal(parseShiftMoneyMinor("250"), 25000);
  assert.equal(parseShiftMoneyMinor("250.5"), 25050);
  assert.equal(parseShiftMoneyMinor("250.75"), 25075);
  assert.equal(parseShiftMoneyMinor("-5"), null);
  assert.equal(parseShiftMoneyMinor("abc"), null);
  assert.equal(parseShiftMoneyMinor("12.345"), null);
});

test("qatarBusinessDate rolls at 06:00 AM Qatar so late-night closes stay on the operating day", () => {
  assert.equal(qatarBusinessDate("2026-10-23T12:00:00+03:00"), "2026-10-23");
  assert.equal(qatarBusinessDate("2026-10-23T23:59:00+03:00"), "2026-10-23");
  assert.equal(qatarBusinessDate("2026-10-24T02:30:00+03:00"), "2026-10-23");
  assert.equal(qatarBusinessDate("2026-10-24T05:59:59+03:00"), "2026-10-23");
  assert.equal(qatarBusinessDate("2026-10-24T06:00:00+03:00"), "2026-10-24");
});

test("denomination totals add QAR faces in minor units", () => {
  const breakdown = emptyDenominationBreakdown();
  breakdown["500"] = 1;
  breakdown["50"] = 2;
  breakdown["1"] = 3;
  assert.equal(denominationTotalMinor(breakdown), 60300);
  assert.equal(parseDenominationBreakdown({ "100": 2, "10": 1 })?.["100"], 2);
  assert.equal(parseDenominationBreakdown({ "100": -1 }), null);
  assert.equal(parseDenominationBreakdown({ "25": 1 }), null);
});

test("card over/short is counted card minus card sales, and stays null when omitted", () => {
  const withCount = computeShiftSummary({
    openingFloatMinor: 10000,
    countedCashMinor: 10000,
    countedCardMinor: 8500,
    orders: [
      {
        id: "o1",
        orderNumber: 1,
        paymentMethod: "card",
        totalMinor: 8000,
        paidAt: "2026-10-23T12:00:00Z",
        sadadReference: null,
      },
    ],
    tenders: [{ orderId: "o1", kind: "card", amountMinor: 8000 }],
  });
  assert.equal(withCount.countedCardMinor, 8500);
  assert.equal(withCount.cardOverShortMinor, 500);

  const omitted = computeShiftSummary({
    openingFloatMinor: 10000,
    countedCashMinor: 10000,
    orders: [],
    tenders: [],
  });
  assert.equal(omitted.countedCardMinor, null);
  assert.equal(omitted.cardOverShortMinor, null);
});

test("day card totals sum only shifts that entered a card count", () => {
  const day = computeDaySummary([
    {
      id: "SH-1",
      openedBy: "a",
      closedBy: "a",
      openedAt: "2026-10-23T08:00:00Z",
      closedAt: "2026-10-23T12:00:00Z",
      openingFloatMinor: 10000,
      countedCashMinor: 10000,
      summary: computeShiftSummary({
        openingFloatMinor: 10000,
        countedCashMinor: 10000,
        countedCardMinor: 5000,
        orders: [
          {
            id: "o1",
            orderNumber: 1,
            paymentMethod: "card",
            totalMinor: 4000,
            paidAt: "2026-10-23T09:00:00Z",
            sadadReference: null,
          },
        ],
        tenders: [{ orderId: "o1", kind: "card", amountMinor: 4000 }],
      }),
    },
    {
      id: "SH-2",
      openedBy: "b",
      closedBy: "b",
      openedAt: "2026-10-23T12:30:00Z",
      closedAt: "2026-10-23T18:00:00Z",
      openingFloatMinor: 10000,
      countedCashMinor: 10000,
      summary: computeShiftSummary({
        openingFloatMinor: 10000,
        countedCashMinor: 10000,
        orders: [
          {
            id: "o2",
            orderNumber: 2,
            paymentMethod: "card",
            totalMinor: 2000,
            paidAt: "2026-10-23T13:00:00Z",
            sadadReference: null,
          },
        ],
        tenders: [{ orderId: "o2", kind: "card", amountMinor: 2000 }],
      }),
    },
  ]);
  assert.equal(day.countedCardMinor, 5000);
  assert.equal(day.cardOverShortMinor, 1000);
  assert.equal(day.shifts[1].countedCardMinor, null);
});

test("legacy shift and day JSON without card or denomination fields still normalize", () => {
  const legacy = normalizeShiftSummary({
    orderCount: 1,
    cashMinor: 4000,
    cardMinor: 0,
    totalSalesMinor: 4000,
    openingFloatMinor: 10000,
    expectedCashMinor: 14000,
    countedCashMinor: 14000,
    overShortMinor: 0,
  });
  assert.equal(legacy.countedCardMinor, null);
  assert.equal(legacy.cardOverShortMinor, null);
  assert.equal(legacy.countedDenominations, null);
  assert.equal(legacy.varianceAlertMinor, 2000);
  assert.equal(
    legacy.tenderBreakdown.find((line) => line.key === "cash")?.amountMinor,
    4000,
  );
  const day = normalizeDaySummary({
    shiftCount: 1,
    shifts: [],
    orderCount: 0,
    cashMinor: 0,
    cardMinor: 0,
    sadadPosMinor: 0,
    sadadMinor: 0,
    payAtPickupMinor: 0,
    totalSalesMinor: 0,
  });
  assert.equal(day.countedCardMinor, null);
  assert.equal(day.refundCount, 0);
});

test("expected cash includes pay-ins, pay-outs, and safe drops, and ignores voided movements", () => {
  const summary = computeShiftSummary({
    openingFloatMinor: 10000,
    countedCashMinor: 10500,
    orders: [],
    tenders: [],
    cashMovements: [
      {
        id: "CM-1",
        kind: "pay_in",
        amountMinor: 2000,
        reason: "Change",
        createdBy: "a",
        createdAt: "2026-10-23T10:00:00Z",
        voidedAt: null,
        voidedBy: null,
      },
      {
        id: "CM-2",
        kind: "pay_out",
        amountMinor: 500,
        reason: "Milk",
        createdBy: "a",
        createdAt: "2026-10-23T10:05:00Z",
        voidedAt: null,
        voidedBy: null,
      },
      {
        id: "CM-3",
        kind: "safe_drop",
        amountMinor: 1000,
        reason: "Safe",
        createdBy: "a",
        createdAt: "2026-10-23T10:10:00Z",
        voidedAt: null,
        voidedBy: null,
      },
      {
        id: "CM-4",
        kind: "pay_in",
        amountMinor: 9000,
        reason: "Wrong",
        createdBy: "a",
        createdAt: "2026-10-23T10:15:00Z",
        voidedAt: "2026-10-23T10:16:00Z",
        voidedBy: "a",
      },
    ],
  });
  assert.equal(summary.payInMinor, 2000);
  assert.equal(summary.payOutMinor, 500);
  assert.equal(summary.safeDropMinor, 1000);
  assert.equal(summary.expectedCashMinor, 10500);
  assert.equal(summary.overShortMinor, 0);
});

test("variance flag is off at and below the threshold, and on above it", () => {
  assert.equal(exceedsVarianceAlert(2000, null, 2000), false);
  assert.equal(exceedsVarianceAlert(1999, 0, 2000), false);
  assert.equal(exceedsVarianceAlert(-2001, null, 2000), true);
  assert.equal(exceedsVarianceAlert(0, 2001, 2000), true);
});

test("tender breakdown equals the named cash, card, Sadad, and pickup fields", () => {
  const summary = computeShiftSummary({
    openingFloatMinor: 50000,
    countedCashMinor: 58500,
    orders: [
      {
        id: "o1",
        orderNumber: 1,
        paymentMethod: "cash",
        totalMinor: 4000,
        paidAt: "2026-10-23T12:00:00Z",
        sadadReference: null,
      },
      {
        id: "o2",
        orderNumber: 2,
        paymentMethod: "card",
        totalMinor: 6000,
        paidAt: "2026-10-23T12:05:00Z",
        sadadReference: null,
      },
      {
        id: "o4",
        orderNumber: 4,
        paymentMethod: "sadad",
        totalMinor: 9000,
        paidAt: "2026-10-23T12:15:00Z",
        sadadReference: "TXN-999",
      },
      {
        id: "o5",
        orderNumber: 5,
        paymentMethod: "sadad_app",
        totalMinor: 3500,
        paidAt: "2026-10-23T12:20:00Z",
        sadadReference: null,
      },
      {
        id: "o6",
        orderNumber: 6,
        paymentMethod: "pay_at_pickup",
        totalMinor: 1500,
        paidAt: "2026-10-23T12:25:00Z",
        sadadReference: null,
      },
    ],
    tenders: [
      { orderId: "o1", kind: "cash", amountMinor: 4000 },
      { orderId: "o2", kind: "card", amountMinor: 6000 },
    ],
  });
  const byKey = Object.fromEntries(
    summary.tenderBreakdown.map((line) => [line.key, line]),
  );
  assert.equal(byKey.cash.amountMinor, summary.cashMinor);
  assert.equal(byKey.card.amountMinor, summary.cardMinor);
  assert.equal(byKey.sadad_app.amountMinor, summary.sadadPosMinor);
  assert.equal(byKey.sadad.amountMinor, summary.sadadMinor);
  assert.equal(byKey.pay_at_pickup.amountMinor, summary.payAtPickupMinor);
  assert.equal(drawerCashMinor(summary.tenderBreakdown), summary.cashMinor);
  assert.equal(byKey.cash.affectsDrawerCash, true);
  assert.equal(byKey.card.affectsDrawerCash, false);
});

test("cash handed back for an order paid in an earlier shift lowers expected cash", () => {
  const summary = computeShiftSummary({
    openingFloatMinor: 10000,
    countedCashMinor: 8000,
    orders: [],
    tenders: [],
    refunds: [{ totalMinor: 2000 }],
    crossShiftCashRefundMinor: 2000,
  });
  assert.equal(summary.expectedCashMinor, 8000);
  assert.equal(summary.overShortMinor, 0);
});

test("settled cash-back adjustments reduce expected cash and normalize safely on legacy rows", () => {
  const summary = computeShiftSummary({
    openingFloatMinor: 10000,
    countedCashMinor: 14500,
    orders: [
      {
        id: "o1",
        orderNumber: 1,
        paymentMethod: "cash",
        totalMinor: 5000,
        paidAt: "2026-10-23T12:00:00Z",
        sadadReference: null,
      },
    ],
    tenders: [{ orderId: "o1", kind: "cash", amountMinor: 5000 }],
    refunds: [{ totalMinor: 500 }],
    cashBackRefundMinor: 500,
  });
  assert.equal(summary.cashBackRefundMinor, 500);
  assert.equal(summary.expectedCashMinor, 14500);
  assert.equal(summary.overShortMinor, 0);

  const legacy = normalizeShiftSummary({
    openingFloatMinor: 5000,
    expectedCashMinor: 5000,
  });
  assert.equal(legacy.crossShiftCashRefundMinor, 0);
  assert.equal(legacy.cashBackRefundMinor, 0);
});

test("CashierOutReport shows dash for uncounted card and reconciles cross-shift and cash-back refunds", () => {
  const uncountedSummary = computeShiftSummary({
    openingFloatMinor: 10000,
    countedCashMinor: null,
    countedCardMinor: null,
    orders: [
      {
        id: "o1",
        orderNumber: 1,
        paymentMethod: "cash",
        totalMinor: 5000,
        paidAt: "2026-10-23T12:00:00Z",
        sadadReference: null,
      },
      {
        id: "o2",
        orderNumber: 2,
        paymentMethod: "card",
        totalMinor: 4000,
        paidAt: "2026-10-23T12:05:00Z",
        sadadReference: null,
      },
    ],
    tenders: [
      { orderId: "o1", kind: "cash", amountMinor: 5000 },
      { orderId: "o2", kind: "card", amountMinor: 4000 },
    ],
    crossShiftCashRefundMinor: 1200,
    cashBackRefundMinor: 300,
  });
  const uncountedHtml = renderToStaticMarkup(
    createElement(CashierOutReport, {
      shift: {
        id: "SH-00000000-0000-0000-0000-000000000001",
        branchId: "down-town",
        businessDate: "2026-10-23",
        status: "open",
        openedAt: "2026-10-23T08:00:00.000Z",
        openedBy: "cashier1",
        openingFloatMinor: 10000,
        closedAt: null,
        closedBy: null,
        countedCashMinor: null,
        closeNote: null,
        openingFloatDenominations: null,
        countedDenominations: null,
        summary: uncountedSummary,
      },
      embedded: true,
    }),
  );
  assert.match(
    uncountedHtml,
    /<span>- Cashier-Out \(Card\)<\/span><span>-<\/span>/,
  );
  assert.match(
    uncountedHtml,
    /<span>- Card Over\/Short<\/span><span>-<\/span>/,
  );
  assert.match(
    uncountedHtml,
    /<span>Card<\/span><span>-<\/span><span>-<\/span>/,
  );
  assert.doesNotMatch(
    uncountedHtml,
    /<span>- Card Over\/Short<\/span><span>0\.00<\/span>/,
  );
  assert.match(
    uncountedHtml,
    /<span>- Prior Shift Cash Refunds<\/span><span>12\.00<\/span>/,
  );
  assert.match(
    uncountedHtml,
    /<span>- Cash Back Adjustments<\/span><span>3\.00<\/span>/,
  );
  // 100.00 + 50.00 - 12.00 - 3.00 = 135.00
  assert.match(
    uncountedHtml,
    /<span>- Total Cash In Register<\/span><span>135\.00<\/span>/,
  );

  const countedSummary = computeShiftSummary({
    openingFloatMinor: 10000,
    countedCashMinor: 15000,
    countedCardMinor: 4200,
    orders: [
      {
        id: "o1",
        orderNumber: 1,
        paymentMethod: "cash",
        totalMinor: 5000,
        paidAt: "2026-10-23T12:00:00Z",
        sadadReference: null,
      },
      {
        id: "o2",
        orderNumber: 2,
        paymentMethod: "card",
        totalMinor: 4000,
        paidAt: "2026-10-23T12:05:00Z",
        sadadReference: null,
      },
    ],
    tenders: [
      { orderId: "o1", kind: "cash", amountMinor: 5000 },
      { orderId: "o2", kind: "card", amountMinor: 4000 },
    ],
  });
  const countedHtml = renderToStaticMarkup(
    createElement(CashierOutReport, {
      shift: {
        id: "SH-00000000-0000-0000-0000-000000000002",
        branchId: "down-town",
        businessDate: "2026-10-23",
        status: "closed",
        openedAt: "2026-10-23T08:00:00.000Z",
        openedBy: "cashier1",
        openingFloatMinor: 10000,
        closedAt: "2026-10-23T16:00:00.000Z",
        closedBy: "cashier1",
        countedCashMinor: 15000,
        closeNote: null,
        openingFloatDenominations: null,
        countedDenominations: null,
        summary: countedSummary,
      },
      embedded: true,
    }),
  );
  assert.match(
    countedHtml,
    /<span>- Cashier-Out \(Card\)<\/span><span>42\.00<\/span>/,
  );
  assert.match(
    countedHtml,
    /<span>- Card Over\/Short<\/span><span>2\.00<\/span>/,
  );
  assert.match(
    countedHtml,
    /<span>Card<\/span><span>42\.00<\/span><span>2\.00<\/span>/,
  );
  assert.doesNotMatch(countedHtml, /Prior Shift Cash Refunds/);
  assert.doesNotMatch(countedHtml, /Cash Back Adjustments/);
});

test("DayClosingReport prints dash for uncounted cash/over-short and breaks out cash refunds", () => {
  const uncountedShift = computeShiftSummary({
    openingFloatMinor: 10000,
    countedCashMinor: null,
    countedCardMinor: null,
    orders: [
      {
        id: "o1",
        orderNumber: 1,
        paymentMethod: "cash",
        totalMinor: 5000,
        paidAt: "2026-10-23T12:00:00Z",
        sadadReference: null,
      },
    ],
    tenders: [{ orderId: "o1", kind: "cash", amountMinor: 5000 }],
    crossShiftCashRefundMinor: 1200,
    cashBackRefundMinor: 300,
  });
  const day = computeDaySummary([
    {
      id: "SH-1",
      openedBy: "cashier1",
      closedBy: null,
      openedAt: "2026-10-23T08:00:00.000Z",
      closedAt: null,
      openingFloatMinor: 10000,
      countedCashMinor: null,
      summary: uncountedShift,
    },
  ]);
  const html = renderToStaticMarkup(
    createElement(DayClosingReport, {
      day: {
        id: "BD-1",
        branchId: "down-town",
        businessDate: "2026-10-23",
        closedAt: "2026-10-23T12:30:00.000Z",
        closedBy: "cashier1",
        summary: day,
      },
      embedded: true,
      midShift: true,
    }),
  );
  assert.match(html, /<span>- Counted Cash<\/span><span>-<\/span>/);
  assert.match(html, /<span>- Over\/Short<\/span><span>-<\/span>/);
  assert.doesNotMatch(html, /<span>- Counted Cash<\/span><span>0\.00<\/span>/);
  assert.doesNotMatch(html, /<span>- Over\/Short<\/span><span>0\.00<\/span>/);
  assert.match(
    html,
    /<span>- Prior Shift Cash Refunds<\/span><span>12\.00<\/span>/,
  );
  assert.match(
    html,
    /<span>- Cash Back Adjustments<\/span><span>3\.00<\/span>/,
  );
});
