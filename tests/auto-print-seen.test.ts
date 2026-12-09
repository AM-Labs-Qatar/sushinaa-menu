import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shouldMarkAutoPrintSeen } from '../src/ordering/auto-print-seen';

test('already-printed and missing orders leave the auto-print seen set', () => {
  assert.equal(shouldMarkAutoPrintSeen(404), true);
  assert.equal(shouldMarkAutoPrintSeen(409, 'ALREADY_PRINTED'), true);
});

test('in-progress claims stay eligible for a later Live Orders retry', () => {
  assert.equal(shouldMarkAutoPrintSeen(409, 'PRINT_IN_PROGRESS'), false);
  assert.equal(shouldMarkAutoPrintSeen(409), false);
  assert.equal(shouldMarkAutoPrintSeen(500), false);
  assert.equal(shouldMarkAutoPrintSeen(200, 'ALREADY_PRINTED'), false);
});
