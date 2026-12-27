import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { connectOrderEvents } from "../src/components/admin/order-events";

class FakeEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  url: string;
  readyState = FakeEventSource.CONNECTING;
  private listeners = new Map<string, Array<() => void>>();
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
    this.readyState = FakeEventSource.OPEN;
  }
  static instances: FakeEventSource[] = [];
  addEventListener(type: string, handler: () => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }
  dispatch(type: string) {
    for (const handler of this.listeners.get(type) ?? []) handler();
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
}

test("kitchen SSE events wake the listener until stop", () => {
  FakeEventSource.instances = [];
  const wakes: number[] = [];
  const handle = connectOrderEvents({
    EventSourceImpl: FakeEventSource as unknown as typeof EventSource,
    onEvent: () => {
      wakes.push(Date.now());
    },
  });
  assert.equal(FakeEventSource.instances.length, 1);
  assert.equal(FakeEventSource.instances[0].url, "/api/admin/orders/events");
  FakeEventSource.instances[0].dispatch("kitchen");
  FakeEventSource.instances[0].dispatch("kitchen");
  assert.equal(wakes.length, 2);
  handle.stop();
  FakeEventSource.instances[0].dispatch("kitchen");
  assert.equal(wakes.length, 2);
  assert.equal(FakeEventSource.instances[0].readyState, FakeEventSource.CLOSED);
});

test("order poller still schedules the 2s fallback after a wake", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const { createOrderPoller } =
    await import("../src/components/admin/order-poller");
  const polls: number[] = [];
  const poller = createOrderPoller({
    hidden: () => false,
    poll: async () => {
      polls.push(Date.now());
      return "ok";
    },
    onUnauthorized: () => {},
  });
  try {
    await poller.start();
    assert.equal(polls.length, 1);
    poller.wake();
    await Promise.resolve();
    assert.equal(polls.length, 2);
    mock.timers.tick(1_999);
    await Promise.resolve();
    assert.equal(polls.length, 2);
    mock.timers.tick(1);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(polls.length, 3);
  } finally {
    poller.stop();
    mock.timers.reset();
  }
});

test("wake during an in-flight poll runs again immediately after", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const { createOrderPoller } =
    await import("../src/components/admin/order-poller");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered = 0;
  const poller = createOrderPoller({
    hidden: () => false,
    poll: async () => {
      entered += 1;
      if (entered === 1) await gate;
      return "ok";
    },
    onUnauthorized: () => {},
  });
  try {
    const first = poller.start();
    await Promise.resolve();
    assert.equal(entered, 1);
    poller.wake();
    release();
    await first;
    mock.timers.tick(0);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(entered, 2);
  } finally {
    poller.stop();
    mock.timers.reset();
  }
});
