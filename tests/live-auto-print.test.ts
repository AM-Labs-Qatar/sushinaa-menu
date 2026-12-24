import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  autoPrintJobsFromPoll,
  liveOrdersAutoPrintEnabled,
  shouldRunShellAutoPrint,
  unprintedNavCount,
} from '../src/ordering/live-auto-print';
import { claimAndPrintStaffOrder } from '../src/ordering/staff-punch-print';

test('Live Orders auto-print stays on unless this device stored false', () => {
  assert.equal(liveOrdersAutoPrintEnabled(null), true);
  assert.equal(liveOrdersAutoPrintEnabled('true'), true);
  assert.equal(liveOrdersAutoPrintEnabled('false'), false);
});

test('shell auto-print keeps running while staff are on Staff Punch', () => {
  assert.equal(shouldRunShellAutoPrint(true), true);
  const jobs = autoPrintJobsFromPoll({
    autoPrint: [{ id: 'SU-1' }],
    amendedAutoPrint: [{ id: 'SU-2', amendedAt: '2026-10-23T12:00:00.000Z' }],
  });
  assert.deepEqual(jobs.map((job) => job.key), ['auto:SU-1', 'amended:SU-2:2026-10-23T12:00:00.000Z']);
});

test('Live Orders nav shows the unprinted count while staff are on another section', () => {
  assert.equal(unprintedNavCount('NewOrder', 3), 3);
  assert.equal(unprintedNavCount('Shifts', 1), 1);
  assert.equal(unprintedNavCount('Orders', 4), 0);
  assert.equal(unprintedNavCount('NewOrder', 0), 0);
});

test('Staff Punch print claim failure is reported so the screen can retry', async () => {
  const failed = await claimAndPrintStaffOrder('SU-9', {
    storedPreference: 'true',
    fetchFn: async () => new Response(JSON.stringify({ code: 'PRINT_FAILED' }), { status: 500 }),
    printFn: async () => undefined,
  });
  assert.equal(failed, 'failed');

  let prints = 0;
  const retried = await claimAndPrintStaffOrder('SU-9', {
    storedPreference: 'true',
    fetchFn: async (url) => {
      if (String(url).endsWith('/print')) {
        return new Response(JSON.stringify({ claimId: 'claim-1' }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    printFn: async () => { prints += 1; },
  });
  assert.equal(retried, 'printed');
  assert.equal(prints, 1);
});

test('Staff Punch iframe print failure is reported instead of swallowed', async () => {
  const result = await claimAndPrintStaffOrder('SU-8', {
    storedPreference: 'true',
    fetchFn: async () => new Response(JSON.stringify({ claimId: 'claim-2' }), { status: 200 }),
    printFn: async () => { throw new Error('iframe print failed'); },
  });
  assert.equal(result, 'failed');
});
