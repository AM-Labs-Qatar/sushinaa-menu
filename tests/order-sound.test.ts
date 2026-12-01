import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createOrderSoundController, NEW_ORDER_CHIME_PLAYS, type AudioClip } from '../src/components/admin/order-sound';

function fakeClip() {
  const listeners = new Set<() => void>();
  let plays = 0;
  let pauses = 0;
  const clip: AudioClip & { plays: () => number; pauses: () => number; finish: () => void } = {
    paused: true,
    muted: false,
    currentTime: 0,
    async play() {
      plays += 1;
      clip.paused = false;
    },
    pause() {
      pauses += 1;
      clip.paused = true;
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
    plays: () => plays,
    pauses: () => pauses,
    finish: () => {
      clip.paused = true;
      for (const listener of [...listeners]) listener();
    },
  };
  return clip;
}

test('new-order chime replays twice (3 plays total) and stops cleanly', () => {
  const newOrder = fakeClip();
  const arrived = fakeClip();
  const amended = fakeClip();
  const ctrl = createOrderSoundController({ newOrder, arrived, amended });

  ctrl.playNewOrder();
  assert.equal(newOrder.plays(), 1);
  newOrder.finish();
  assert.equal(newOrder.plays(), 2);
  newOrder.finish();
  assert.equal(newOrder.plays(), NEW_ORDER_CHIME_PLAYS);
  newOrder.finish();
  assert.equal(newOrder.plays(), NEW_ORDER_CHIME_PLAYS);
  assert.equal(amended.plays(), 0);
  assert.equal(arrived.plays(), 0);

  ctrl.dispose();
});

test('amended ringtone plays once per edit and dispose cancels further replays', () => {
  const newOrder = fakeClip();
  const arrived = fakeClip();
  const amended = fakeClip();
  const ctrl = createOrderSoundController({ newOrder, arrived, amended });

  ctrl.playAmended();
  assert.equal(amended.plays(), 1);
  amended.finish();
  assert.equal(amended.plays(), 1);

  ctrl.playNewOrder();
  assert.equal(newOrder.plays(), 1);
  ctrl.dispose();
  newOrder.finish();
  assert.equal(newOrder.plays(), 1);
});

test('amended ringtone WAV asset ships in public/ and is ~4.6 seconds', () => {
  const buf = readFileSync('public/order-amended-ringtone.wav');
  assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(buf.subarray(8, 12).toString('ascii'), 'WAVE');
  const sampleRate = buf.readUInt32LE(24);
  const byteRate = buf.readUInt32LE(28);
  const dataSize = buf.readUInt32LE(40);
  const duration = dataSize / byteRate;
  assert.ok(sampleRate >= 22050, `unexpected sample rate ${sampleRate}`);
  assert.ok(duration >= 4.0 && duration <= 5.5, `expected ~4.6s ringtone, got ${duration.toFixed(2)}s`);
});
