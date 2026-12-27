import assert from "node:assert/strict";
import { test } from "node:test";
import {
  closeLiveDetailAfterCollect,
  closeLiveDetailOnRefresh,
} from "../src/ordering/live-detail-close";

test("live detail closes only for terminal statuses when closeOnTerminal is on", () => {
  assert.equal(closeLiveDetailOnRefresh("placed", true), false);
  assert.equal(closeLiveDetailOnRefresh("ready", true), false);
  assert.equal(closeLiveDetailOnRefresh("completed", true), true);
  assert.equal(closeLiveDetailOnRefresh("cancelled", true), true);
  assert.equal(closeLiveDetailOnRefresh("refunded", true), true);
  assert.equal(closeLiveDetailOnRefresh("completed", false), false);
});

test("settlement print failure holds the live detail open through refresh", () => {
  assert.equal(closeLiveDetailOnRefresh("completed", true, true), false);
  assert.equal(closeLiveDetailOnRefresh("completed", true, false), true);
});

test("live Collect closes only after settlement print succeeds", () => {
  assert.equal(closeLiveDetailAfterCollect(true, true), true);
  assert.equal(closeLiveDetailAfterCollect(true, false), false);
  assert.equal(closeLiveDetailAfterCollect(false, true), false);
  assert.equal(closeLiveDetailAfterCollect(false, false), false);
});
