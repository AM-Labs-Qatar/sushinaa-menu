import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OBSERVABILITY_POLL_SAMPLE_RATE,
  observabilityTraceDecisionFor,
  observabilityTracesSampleRate,
} from "../src/observability/options";
import { sentrySharedInitFields } from "../src/observability/vendors/sentry/shared-init";

test("never samples telemetry tunnel, SSE wake streams, or immutable media", () => {
  for (const input of [
    { name: "POST /monitoring" },
    {
      name: "POST /monitoring/",
      attributes: { "http.request.method": "POST", "url.path": "/monitoring" },
    },
    { name: "POST /sentry-tunnel" },
    { name: "GET /api/admin/orders/events" },
    { name: "GET /api/media/0123456789abcdef" },
    {
      name: "http.server",
      attributes: {
        "http.request.method": "GET",
        "http.target": "/api/admin/orders/events?x=1",
      },
    },
  ]) {
    assert.deepEqual(observabilityTraceDecisionFor(input), {
      sampleRate: 0,
      inheritParent: false,
    });
  }
});

test("downsamples high-frequency GET polling endpoints without affecting mutations", () => {
  assert.deepEqual(
    observabilityTraceDecisionFor({
      name: "GET /api/admin/orders?page=1&limit=50&version=all:4",
    }),
    { sampleRate: OBSERVABILITY_POLL_SAMPLE_RATE, inheritParent: false },
  );
  assert.deepEqual(
    observabilityTraceDecisionFor({ name: "GET /api/orders/SU-1234" }),
    { sampleRate: OBSERVABILITY_POLL_SAMPLE_RATE, inheritParent: false },
  );
  assert.deepEqual(
    observabilityTraceDecisionFor({ name: "POST /api/admin/orders" }),
    { sampleRate: observabilityTracesSampleRate(), inheritParent: true },
  );
  assert.deepEqual(
    observabilityTraceDecisionFor({ name: "POST /api/orders" }),
    { sampleRate: observabilityTracesSampleRate(), inheritParent: true },
  );
  assert.deepEqual(
    observabilityTraceDecisionFor({ name: "POST /api/payments/webhook" }),
    { sampleRate: observabilityTracesSampleRate(), inheritParent: true },
  );
  assert.deepEqual(
    observabilityTraceDecisionFor({
      name: "POST /api/orders/SU-1234/pay/begin",
    }),
    { sampleRate: observabilityTracesSampleRate(), inheritParent: true },
  );
});

test("sentrySharedInitFields does not let parent tracing force noise routes", () => {
  const { tracesSampler } = sentrySharedInitFields();
  const inheritForced = () => 1;
  assert.equal(
    tracesSampler({
      name: "POST /sentry-tunnel",
      inheritOrSampleWith: inheritForced,
    }),
    0,
  );
  assert.equal(
    tracesSampler({
      name: "GET /api/admin/orders/events",
      inheritOrSampleWith: inheritForced,
    }),
    0,
  );
  assert.equal(
    tracesSampler({
      name: "GET /api/media/abc123",
      inheritOrSampleWith: inheritForced,
    }),
    0,
  );
  assert.equal(
    tracesSampler({
      name: "GET /api/admin/orders",
      inheritOrSampleWith: inheritForced,
    }),
    OBSERVABILITY_POLL_SAMPLE_RATE,
  );
  assert.equal(
    tracesSampler({
      name: "POST /api/payments/callback",
      inheritOrSampleWith: inheritForced,
    }),
    1,
  );
  assert.equal(
    tracesSampler({
      name: "POST /api/payments/callback",
      inheritOrSampleWith: (r) => r,
    }),
    0.1,
  );
});
