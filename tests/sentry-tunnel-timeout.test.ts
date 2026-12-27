import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { POST, TUNNEL_TIMEOUT_MS } from "../src/app/sentry-tunnel/route";
import * as Sentry from "@sentry/nextjs";

/** Fresh SDK client, so each test's local ingest port is the allowed DSN. */
async function initTunnelSdk(port: number) {
  await Sentry.close(0);
  Sentry.init({
    dsn: "http://public@127.0.0.1:" + port + "/1",
    integrations: [Sentry.serveTunnelIntegration({ path: "/monitoring" })],
  });
}

test("tunnel timeout budget is a few seconds", () => {
  assert.ok(TUNNEL_TIMEOUT_MS >= 3_000 && TUNNEL_TIMEOUT_MS <= 10_000);
});

test("a stalled incoming envelope body gets a 504 instead of hanging", async () => {
  const stalled = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode('{"dsn":"https://k@example.invalid/1"}\n'),
      );
      // never closed
    },
  });
  const request = new Request("https://order.sushinaa.qa/monitoring", {
    method: "POST",
    headers: { "content-type": "application/x-sentry-envelope" },
    body: stalled,
    duplex: "half",
  } as RequestInit);
  const started = Date.now();
  const response = await POST(request);
  const elapsed = Date.now() - started;
  assert.equal(response.status, 504);
  assert.ok(elapsed < TUNNEL_TIMEOUT_MS + 2_000, "elapsed " + elapsed);
});

test("a hanging Sentry ingest gets a 504 instead of hanging", async () => {
  const sockets = new Set<import("node:net").Socket>();
  const server: Server = createServer(() => {
    // accept but never answer
  });
  server.on("connection", (s) => sockets.add(s));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  // The tunnel only forwards envelopes for the server SDK's own DSN.
  await initTunnelSdk(port);
  try {
    const envelope =
      '{"dsn":"http://public@127.0.0.1:' +
      port +
      '/1"}\n{"type":"event"}\n{}\n';
    const request = new Request("https://order.sushinaa.qa/sentry-tunnel", {
      method: "POST",
      headers: {
        "content-type": "application/x-sentry-envelope",
        "content-length": String(Buffer.byteLength(envelope)),
      },
      body: envelope,
    });
    const started = Date.now();
    const response = await POST(request);
    const elapsed = Date.now() - started;
    assert.equal(response.status, 504);
    assert.ok(elapsed < TUNNEL_TIMEOUT_MS + 2_000, "elapsed " + elapsed);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("route exports a short maxDuration backstop", async () => {
  const route = await import("../src/app/sentry-tunnel/route");
  assert.equal(typeof route.maxDuration, "number");
  assert.ok(route.maxDuration <= 10, "maxDuration " + route.maxDuration);
  assert.ok(
    route.maxDuration * 1000 > TUNNEL_TIMEOUT_MS,
    "maxDuration must exceed the tunnel timeout",
  );
});

test("the upstream Sentry connection is aborted when the tunnel times out", async () => {
  const t0 = Date.now();
  let closedAt = -1;
  const server: Server = createServer(() => {});
  server.on("connection", (s) => {
    s.on("close", () => {
      if (closedAt === -1) closedAt = Date.now() - t0;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await initTunnelSdk(port);
  try {
    const envelope =
      '{"dsn":"http://public@127.0.0.1:' +
      port +
      '/1"}\n{"type":"event"}\n{}\n';
    const request = new Request("https://order.sushinaa.qa/sentry-tunnel", {
      method: "POST",
      headers: { "content-type": "application/x-sentry-envelope" },
      body: envelope,
    });
    const response = await POST(request);
    assert.equal(response.status, 504);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.ok(closedAt !== -1, "upstream socket was not closed");
    assert.ok(closedAt < TUNNEL_TIMEOUT_MS + 2_000, "closed at " + closedAt);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("an envelope for another DSN is rejected without forwarding", async () => {
  Sentry.init({
    dsn: "https://public@o1.ingest.example.invalid/1",
    integrations: [Sentry.serveTunnelIntegration({ path: "/monitoring" })],
  });
  const envelope =
    '{"dsn":"https://public@o2.ingest.example.invalid/2"}\n{"type":"event"}\n{}\n';
  const response = await POST(
    new Request("https://order.sushinaa.qa/sentry-tunnel", {
      method: "POST",
      headers: { "content-type": "application/x-sentry-envelope" },
      body: envelope,
    }),
  );
  assert.equal(response.status, 403);
});
