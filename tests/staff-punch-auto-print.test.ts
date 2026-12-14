import assert from 'node:assert/strict';
import { test } from 'node:test';
import { staffPunchAutoPrintEnabled } from '../src/ordering/staff-punch-auto-print';

test('Staff Punch auto-print is off when the device stored nothing', () => {
  assert.equal(staffPunchAutoPrintEnabled(null), false);
});

test('Staff Punch auto-print stays on for a device that explicitly stored on', () => {
  assert.equal(staffPunchAutoPrintEnabled('true'), true);
});

test('Staff Punch auto-print stays off for a device that stored off or junk', () => {
  assert.equal(staffPunchAutoPrintEnabled('false'), false);
  assert.equal(staffPunchAutoPrintEnabled(''), false);
});
