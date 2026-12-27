import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createLiveRefetchGate,
  LIVE_SAFETY_REFRESH_MS,
} from "../src/components/admin/live-refetch";
import { POLL_OK_MS } from "../src/components/admin/order-poller";

const quiet = { newOrders: 0, arrived: 0, amended: 0, cursorMoved: false };

function clock() {
  let t = 1_000_000;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

test("an unchanged poll does not refetch the list", () => {
  const c = clock();
  const gate = createLiveRefetchGate(c.now);
  for (let i = 0; i < 10; i++) {
    c.advance(POLL_OK_MS);
    assert.equal(gate.shouldRefetch(quiet), false);
  }
});

test("a new, arrived or amended order, or a moved cursor, refetches once", () => {
  const gate = createLiveRefetchGate(clock().now);
  assert.equal(gate.shouldRefetch({ ...quiet, newOrders: 1 }), true);
  assert.equal(gate.shouldRefetch({ ...quiet, arrived: 1 }), true);
  assert.equal(gate.shouldRefetch({ ...quiet, amended: 2 }), true);
  assert.equal(gate.shouldRefetch({ ...quiet, cursorMoved: true }), true);
  assert.equal(gate.shouldRefetch(quiet), false);
});

test("an SSE kitchen event (status change or void on another device) refetches on the next poll only", () => {
  const gate = createLiveRefetchGate(clock().now);
  gate.markKitchenEvent();
  assert.equal(gate.shouldRefetch(quiet), true);
  assert.equal(gate.shouldRefetch(quiet), false);
});

test("without SSE events a quiet board still refetches every 30 s", () => {
  assert.ok(LIVE_SAFETY_REFRESH_MS >= 30_000);
  const c = clock();
  const gate = createLiveRefetchGate(c.now);
  c.advance(LIVE_SAFETY_REFRESH_MS - 1);
  assert.equal(gate.shouldRefetch(quiet), false);
  c.advance(1);
  assert.equal(gate.shouldRefetch(quiet), true);
  c.advance(POLL_OK_MS);
  assert.equal(gate.shouldRefetch(quiet), false);
});

test("polling stays at 2 s", () => {
  assert.equal(POLL_OK_MS, 2_000);
});
