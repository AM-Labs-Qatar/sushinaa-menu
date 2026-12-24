import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatQatarDateTime, isoFromQatarDateTime, qatarDateTimeParts, qatarEndOfDay } from '../src/lib/datetime';

test('Qatar date and time round-trip to the same instant the summary shows', () => {
  const iso = isoFromQatarDateTime('2026-12-31', '23:59');
  assert.equal(iso, '2026-12-31T20:59:00.000Z');
  assert.deepEqual(qatarDateTimeParts(iso), { date: '2026-12-31', time: '23:59' });
  assert.equal(formatQatarDateTime(iso), '31-12-2026 11:59 pm');
});

test('Tonight uses Qatar 23:59, not the machine zone', () => {
  const now = new Date('2026-12-24T22:30:00.000Z');
  assert.deepEqual(qatarDateTimeParts(now), { date: '2026-12-25', time: '01:30' });
  assert.deepEqual(qatarEndOfDay(0, now), { date: '2026-12-25', time: '23:59' });
  assert.equal(isoFromQatarDateTime('2026-12-25', '23:59'), '2026-12-25T20:59:00.000Z');
});

test('isoFromQatarDateTime rejects rolled-over dates, out-of-range times, and malformed strings', () => {
  assert.equal(isoFromQatarDateTime('2026-02-30', '12:00'), '');
  assert.equal(isoFromQatarDateTime('2026-12-31', '25:00'), '');
  assert.equal(isoFromQatarDateTime('2026-12-31', '12:60'), '');
  assert.equal(isoFromQatarDateTime('not-a-date', '12:00'), '');
  assert.equal(isoFromQatarDateTime('2026/12/31', '12:00'), '');
  assert.equal(isoFromQatarDateTime('2026-12-31', '9:00'), '');
  assert.equal(isoFromQatarDateTime('', '12:00'), '');
  assert.equal(isoFromQatarDateTime('2026-12-31', ''), '');
});
