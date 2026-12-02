import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cashNoteSuggestions,
  effectiveOrderTenders,
  formatSplitShares,
  isCardLast4,
  isCounterPaymentMethod,
  isStoredTenderKind,
  ordersExportPaymentLabel,
  parseCashReceivedMajor,
  parseSplitCashMajor,
  parseSplitPortionMajor,
  paymentMethodFromTenders,
  sanitizeCardLast4Input,
  sanitizeCashMajorInput,
  singleTender,
  tendersForMode,
  tendersRequiredForCollect,
  validateTenders,
} from '../src/ordering/counter-tender';
import { OrderError } from '../src/ordering/errors';

test('tenders required only for unsettled counter orders', () => {
  assert.equal(tendersRequiredForCollect('counter', null), true);
  assert.equal(tendersRequiredForCollect('counter', '2026-01-01T00:00:00Z'), false);
  assert.equal(tendersRequiredForCollect('pay_at_pickup', null), false);
  assert.equal(tendersRequiredForCollect('cash', '2026-01-01T00:00:00Z'), false);
});

test('single cash or card equals total', () => {
  assert.deepEqual(singleTender('cash', 1500), [{ kind: 'cash', amountMinor: 1500 }]);
  assert.deepEqual(singleTender('card', 1500, '1234'), [{ kind: 'card', amountMinor: 1500, cardLast4: '1234' }]);
  assert.equal(paymentMethodFromTenders(singleTender('card', 1500, '1234')), 'card');
});

test('split cash+card must sum to total', () => {
  const lines = validateTenders([
    { kind: 'cash', amountMinor: 500 },
    { kind: 'card', amountMinor: 1000, cardLast4: '1234' },
  ], 1500);
  assert.equal(paymentMethodFromTenders(lines), 'split');
});

test('rejects bad tender shapes', () => {
  assert.throws(() => validateTenders([{ kind: 'cash', amountMinor: 100 }], 200), (e: unknown) => e instanceof OrderError && e.code === 'INVALID_TENDER');
  assert.throws(() => validateTenders([
    { kind: 'cash', amountMinor: 100 },
    { kind: 'cash', amountMinor: 100 },
  ], 200), (e: unknown) => e instanceof OrderError && e.code === 'INVALID_TENDER');
  assert.throws(() => validateTenders([], 100), (e: unknown) => e instanceof OrderError && e.code === 'INVALID_TENDER');
});

test('zero-due accepts empty tenders only', () => {
  assert.deepEqual(validateTenders([], 0), []);
  assert.equal(paymentMethodFromTenders([]), 'cash');
  assert.deepEqual(singleTender('card', 0), []);
  assert.throws(() => validateTenders([{ kind: 'cash', amountMinor: 1 }], 0), (e: unknown) => e instanceof OrderError && e.code === 'INVALID_TENDER');
});

test('export payment labels separate staff counter from pickup', () => {
  assert.equal(ordersExportPaymentLabel({ paidAt: null, paymentMethod: 'counter' }), 'Pay at counter');
  assert.equal(ordersExportPaymentLabel({ paidAt: null, paymentMethod: 'pay_at_pickup' }), 'Pay at pickup');
  assert.equal(ordersExportPaymentLabel({ paidAt: '2026-01-01T00:00:00Z', paymentMethod: 'split' }), 'Split');
  assert.equal(ordersExportPaymentLabel({ paidAt: '2026-01-01T00:00:00Z', paymentMethod: 'card' }), 'Card');
});

test('parseSplitCashMajor accepts a cash portion under the total', () => {
  assert.deepEqual(parseSplitCashMajor('50.00', 12600), { ok: true, cashMinor: 5000, cardMinor: 7600 });
  assert.deepEqual(parseSplitCashMajor('0.01', 12600), { ok: true, cashMinor: 1, cardMinor: 12599 });
});

test('parseSplitCashMajor rejects empty, junk, zero, and full total', () => {
  assert.deepEqual(parseSplitCashMajor('', 12600), { ok: false, reason: 'empty' });
  assert.deepEqual(parseSplitCashMajor('12.345', 12600), { ok: false, reason: 'invalid' });
  assert.deepEqual(parseSplitCashMajor('abc', 12600), { ok: false, reason: 'invalid' });
  assert.deepEqual(parseSplitCashMajor('0', 12600), { ok: false, reason: 'too_small' });
  assert.deepEqual(parseSplitCashMajor('126', 12600), { ok: false, reason: 'too_large' });
  assert.deepEqual(parseSplitCashMajor('200', 12600), { ok: false, reason: 'too_large' });
});

test('parseSplitPortionMajor with the card side typed leaves cash as the rest', () => {
  assert.deepEqual(parseSplitPortionMajor('76.00', 12600, 'card'), { ok: true, cashMinor: 5000, cardMinor: 7600 });
  assert.deepEqual(parseSplitPortionMajor('0.01', 12600, 'card'), { ok: true, cashMinor: 12599, cardMinor: 1 });
  assert.deepEqual(parseSplitPortionMajor('', 12600, 'card'), { ok: false, reason: 'empty' });
  assert.deepEqual(parseSplitPortionMajor('126', 12600, 'card'), { ok: false, reason: 'too_large' });
  assert.deepEqual(parseSplitPortionMajor('50.00', 12600, 'cash'), parseSplitCashMajor('50.00', 12600));
});

test('sanitizeCashMajorInput keeps digits and two decimals', () => {
  assert.equal(sanitizeCashMajorInput('12.345a'), '12.34');
  assert.equal(sanitizeCashMajorInput('1.2.3'), '1.23');
  assert.equal(sanitizeCashMajorInput('-50'), '50');
});

test('formatSplitShares labels each tender as a whole percent of the total', () => {
  assert.deepEqual(formatSplitShares(5000, 12600), { cashPercent: '40%', cardPercent: '60%' });
  assert.deepEqual(formatSplitShares(6300, 12600), { cashPercent: '50%', cardPercent: '50%' });
  assert.deepEqual(formatSplitShares(1, 3), { cashPercent: '33%', cardPercent: '67%' });
  assert.deepEqual(formatSplitShares(2, 3), { cashPercent: '67%', cardPercent: '33%' });
});

test('formatSplitShares does not round a tiny remainder to 0% or 100%', () => {
  assert.deepEqual(formatSplitShares(1, 12600), { cashPercent: '<1%', cardPercent: '>99%' });
  assert.deepEqual(formatSplitShares(12599, 12600), { cashPercent: '>99%', cardPercent: '<1%' });
});

test('formatSplitShares returns null unless cash is a positive portion of the total', () => {
  assert.equal(formatSplitShares(0, 12600), null);
  assert.equal(formatSplitShares(12600, 12600), null);
  assert.equal(formatSplitShares(20000, 12600), null);
  assert.equal(formatSplitShares(1, 0), null);
  assert.equal(formatSplitShares(1.5, 12600), null);
});

test('card lines must carry the last 4 digits, cash lines must not', () => {
  assert.equal(isCardLast4('1234'), true);
  assert.equal(isCardLast4('123'), false);
  assert.equal(isCardLast4('12a4'), false);
  assert.equal(isCardLast4(undefined), false);
  assert.equal(sanitizeCardLast4Input('12a34b5'), '1234');
  assert.throws(() => validateTenders([{ kind: 'card', amountMinor: 1500 }], 1500), (e: unknown) => e instanceof OrderError && e.code === 'INVALID_TENDER');
  assert.throws(() => validateTenders([{ kind: 'card', amountMinor: 1500, cardLast4: '123' }], 1500), (e: unknown) => e instanceof OrderError && e.code === 'INVALID_TENDER');
  assert.throws(() => validateTenders([{ kind: 'cash', amountMinor: 1500, cardLast4: '1234' }], 1500), (e: unknown) => e instanceof OrderError && e.code === 'INVALID_TENDER');
  assert.throws(() => singleTender('card', 1500), (e: unknown) => e instanceof OrderError && e.code === 'INVALID_TENDER');
});

test('tendersForMode builds the same lines for collect and correction', () => {
  assert.deepEqual(tendersForMode('cash', '', '', 1500), [{ kind: 'cash', amountMinor: 1500 }]);
  assert.deepEqual(tendersForMode('card', '', '1234', 1500), [{ kind: 'card', amountMinor: 1500, cardLast4: '1234' }]);
  assert.equal(tendersForMode('card', '', '', 1500), null);
  assert.equal(tendersForMode('card', '', '123', 1500), null);
  assert.deepEqual(tendersForMode('split', '50.00', '4242', 12600), [
    { kind: 'cash', amountMinor: 5000 },
    { kind: 'card', amountMinor: 7600, cardLast4: '4242' },
  ]);
  assert.equal(tendersForMode('split', '50.00', '', 12600), null);
  assert.equal(tendersForMode('split', '', '4242', 12600), null);
});

test('tendersForMode with the card side typed builds the same lines with cash as the rest', () => {
  assert.deepEqual(tendersForMode('split', '76.00', '4242', 12600, 'card'), [
    { kind: 'cash', amountMinor: 5000 },
    { kind: 'card', amountMinor: 7600, cardLast4: '4242' },
  ]);
  assert.equal(tendersForMode('split', '126.00', '4242', 12600, 'card'), null);
  assert.equal(tendersForMode('split', '76.00', '', 12600, 'card'), null);
});

test('sadad_app settles as a single tender without last 4 digits and cannot split', () => {
  assert.deepEqual(singleTender('sadad_app', 2500), [{ kind: 'sadad_app', amountMinor: 2500 }]);
  assert.deepEqual(tendersForMode('sadad_app', '', '', 2500), [{ kind: 'sadad_app', amountMinor: 2500 }]);
  assert.equal(paymentMethodFromTenders([{ kind: 'sadad_app', amountMinor: 2500 }]), 'sadad_app');
  assert.equal(ordersExportPaymentLabel({ paidAt: '2026-01-01T00:00:00Z', paymentMethod: 'sadad_app' }), 'Sadad Payment');
  assert.throws(
    () => validateTenders([{ kind: 'sadad_app', amountMinor: 2500, cardLast4: '1234' }], 2500),
    (e: unknown) => e instanceof OrderError && e.code === 'INVALID_TENDER',
  );
  assert.throws(
    () => validateTenders([{ kind: 'cash', amountMinor: 1000 }, { kind: 'sadad_app', amountMinor: 1500 }], 2500),
    (e: unknown) => e instanceof OrderError && e.code === 'INVALID_TENDER',
  );
  assert.equal(isCounterPaymentMethod('sadad_app'), true);
  assert.equal(isCounterPaymentMethod('sadad'), false);
  assert.equal(isStoredTenderKind('cash'), true);
  assert.equal(isStoredTenderKind('card'), true);
  assert.equal(isStoredTenderKind('sadad_app'), false);
  assert.deepEqual(effectiveOrderTenders('sadad_app', '2026-01-01T00:00:00Z', 2500, []), [{ kind: 'sadad_app', amountMinor: 2500 }]);
  assert.deepEqual(effectiveOrderTenders('cash', '2026-01-01T00:00:00Z', 2500, [{ kind: 'cash', amountMinor: 2500 }]), [{ kind: 'cash', amountMinor: 2500 }]);
});

test('parseCashReceivedMajor requires at least totalMinor and computes integer change', () => {
  assert.deepEqual(parseCashReceivedMajor('', 5300), { ok: false, reason: 'empty' });
  assert.deepEqual(parseCashReceivedMajor('   ', 5300), { ok: false, reason: 'empty' });
  assert.deepEqual(parseCashReceivedMajor('abc', 5300), { ok: false, reason: 'invalid' });
  assert.deepEqual(parseCashReceivedMajor('12.345', 5300), { ok: false, reason: 'invalid' });
  assert.deepEqual(parseCashReceivedMajor('52.99', 5300), { ok: false, reason: 'insufficient' });
  assert.deepEqual(parseCashReceivedMajor('53', 5300), { ok: true, receivedMinor: 5300, changeMinor: 0 });
  assert.deepEqual(parseCashReceivedMajor('53.00', 5300), { ok: true, receivedMinor: 5300, changeMinor: 0 });
  assert.deepEqual(parseCashReceivedMajor('100', 5300), { ok: true, receivedMinor: 10000, changeMinor: 4700 });
  assert.deepEqual(parseCashReceivedMajor('50', 3475), { ok: true, receivedMinor: 5000, changeMinor: 1525 });
  assert.deepEqual(parseCashReceivedMajor('50', 0), { ok: false, reason: 'invalid' });
});

test('cashNoteSuggestions returns up to 3 QAR denominations above the total', () => {
  assert.deepEqual(cashNoteSuggestions(5300), [10000, 20000, 50000]);
  assert.deepEqual(cashNoteSuggestions(3475), [5000, 10000, 20000]);
  assert.deepEqual(cashNoteSuggestions(50000), []);
});
