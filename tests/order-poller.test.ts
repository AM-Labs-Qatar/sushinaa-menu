import { mock, test } from "node:test";
import assert from "node:assert/strict";
import {
  createOrderPoller,
  POLL_BACKGROUND_MS,
  POLL_IDLE_AFTER,
  POLL_IDLE_MS,
  POLL_OK_MS,
  type PollResult,
} from "../src/components/admin/order-poller";

test("orders poller pauses while the tab is hidden, backs off on errors and resets on success", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const results: PollResult[] = [
    "ok",
    "fail",
    "fail",
    "fail",
    "fail",
    "ok",
    "unauthorized",
  ];
  const polls: number[] = [];
  let hidden = false;
  let unauthorized = 0;
  const poller = createOrderPoller({
    hidden: () => hidden,
    poll: async () => {
      polls.push(Date.now());
      return results.shift() ?? "ok";
    },
    onUnauthorized: () => {
      unauthorized += 1;
    },
  });
  try {
    await poller.start();
    assert.equal(polls.length, 1);
    hidden = true;
    mock.timers.tick(2_000);
    await Promise.resolve();
    assert.equal(polls.length, 1);
    hidden = false;
    await poller.wake();
    assert.equal(polls.length, 2);
    const waits = [5_000, 15_000, 30_000, 30_000];
    for (let step = 0; step < waits.length; step += 1) {
      mock.timers.tick(waits[step] - 1);
      await Promise.resolve();
      assert.equal(polls.length, 2 + step);
      mock.timers.tick(1);
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(polls.length, 3 + step);
    }
    mock.timers.tick(2_000);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(unauthorized, 1);
    const stopped = polls.length;
    mock.timers.tick(30_000);
    await Promise.resolve();
    assert.equal(polls.length, stopped);
  } finally {
    poller.stop();
    mock.timers.reset();
  }
});

test("orders poller slows after quiet polls and in a background tab, and a change resets it", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const polls: number[] = [];
  let next: PollResult = "unchanged";
  let background = false;
  const poller = createOrderPoller({
    hidden: () => false,
    background: () => background,
    poll: async () => {
      polls.push(Date.now());
      return next;
    },
    onUnauthorized: () => {},
  });
  async function waitFor(ms: number) {
    const count = polls.length;
    mock.timers.tick(ms - 1);
    await Promise.resolve();
    assert.equal(polls.length, count, `polled before ${ms} ms`);
    mock.timers.tick(1);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(polls.length, count + 1, `no poll after ${ms} ms`);
  }
  try {
    await poller.start();
    for (let quiet = 1; quiet < POLL_IDLE_AFTER; quiet += 1)
      await waitFor(POLL_OK_MS);
    await waitFor(POLL_IDLE_MS);
    await waitFor(POLL_IDLE_MS);
    next = "ok";
    await poller.wake();
    // Each delay is picked when the poll finishes.
    background = true;
    await waitFor(POLL_OK_MS);
    await waitFor(POLL_BACKGROUND_MS);
    background = false;
    await waitFor(POLL_BACKGROUND_MS);
    await waitFor(POLL_OK_MS);
  } finally {
    poller.stop();
    mock.timers.reset();
  }
});
