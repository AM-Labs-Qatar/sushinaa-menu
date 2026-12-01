import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeShiftSummary, parseShiftMoneyMinor, qatarBusinessDate } from '../src/ordering/shift-math';

test('computeShiftSummary separates cash, card, split tenders, POS Sadad, and Sadad website orders', () => {
  const summary = computeShiftSummary({
    openingFloatMinor: 50000, // 500.00 QAR
    countedCashMinor: 58500,  // 585.00 QAR (over by 15.00)
    orders: [
      { id: 'o1', orderNumber: 1, paymentMethod: 'cash', totalMinor: 4000, paidAt: '2026-10-23T12:00:00Z', sadadReference: null },
      { id: 'o2', orderNumber: 2, paymentMethod: 'card', totalMinor: 6000, paidAt: '2026-10-23T12:05:00Z', sadadReference: null },
      { id: 'o3', orderNumber: 3, paymentMethod: 'split', totalMinor: 5000, paidAt: '2026-10-23T12:10:00Z', sadadReference: null },
      { id: 'o4', orderNumber: 4, paymentMethod: 'sadad', totalMinor: 9000, paidAt: '2026-10-23T12:15:00Z', sadadReference: 'TXN-999' },
      { id: 'o5', orderNumber: 5, paymentMethod: 'sadad_app', totalMinor: 3500, paidAt: '2026-10-23T12:20:00Z', sadadReference: null },
    ],
    tenders: [
      { orderId: 'o1', kind: 'cash', amountMinor: 4000 },
      { orderId: 'o2', kind: 'card', amountMinor: 6000 },
      { orderId: 'o3', kind: 'cash', amountMinor: 3000 },
      { orderId: 'o3', kind: 'card', amountMinor: 2000 },
    ],
  });

  assert.equal(summary.orderCount, 5);
  assert.equal(summary.posOrderCount, 4);
  assert.equal(summary.cashMinor, 7000);
  assert.equal(summary.cardMinor, 8000);
  assert.equal(summary.sadadPosMinor, 3500);
  assert.equal(summary.sadadOrderCount, 1);
  assert.equal(summary.sadadMinor, 9000);
  assert.equal(summary.sadadOrders[0].reference, 'TXN-999');
  assert.equal(summary.totalSalesMinor, 27500);
  assert.equal(summary.expectedCashMinor, 57000);
  assert.equal(summary.overShortMinor, 1500);
});

test('parseShiftMoneyMinor parses valid non-negative QAR strings and rejects invalid input', () => {
  assert.equal(parseShiftMoneyMinor('0'), 0);
  assert.equal(parseShiftMoneyMinor('250'), 25000);
  assert.equal(parseShiftMoneyMinor('250.5'), 25050);
  assert.equal(parseShiftMoneyMinor('250.75'), 25075);
  assert.equal(parseShiftMoneyMinor('-5'), null);
  assert.equal(parseShiftMoneyMinor('abc'), null);
  assert.equal(parseShiftMoneyMinor('12.345'), null);
});

test('qatarBusinessDate rolls at 06:00 AM Qatar so late-night closes stay on the operating day', () => {
  assert.equal(qatarBusinessDate('2026-10-23T12:00:00+03:00'), '2026-10-23');
  assert.equal(qatarBusinessDate('2026-10-23T23:59:00+03:00'), '2026-10-23');
  assert.equal(qatarBusinessDate('2026-10-24T02:30:00+03:00'), '2026-10-23');
  assert.equal(qatarBusinessDate('2026-10-24T05:59:59+03:00'), '2026-10-23');
  assert.equal(qatarBusinessDate('2026-10-24T06:00:00+03:00'), '2026-10-24');
});
