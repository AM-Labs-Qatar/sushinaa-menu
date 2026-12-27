import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Regression: prod POST /monitoring timed out at Vercel's 10s cap even though
 * the route has a 5s deadline. The server integration was set up with the default
 * intercept: true, so Sentry's node:http hook answered /monitoring before the app
 * (and our route) ever saw the request. Its forwarder has no read timeout and a
 * fixed 30s upstream abort.
 *
 * This boots a real node:http server after initServerObservability(), the way
 * Next does, with an ingest that never answers.
 */

const TEST_BUDGET_MS = 9_000;

function post(url: string, body: string) {
  return new Promise<{ status: number; elapsed: number }>((resolve, reject) => {
    const started = Date.now();
    const target = new URL(url);
    const req = httpRequest(
      {
        host: target.hostname,
        port: target.port,
        path: target.pathname,
        method: "POST",
        headers: {
          "content-type": "application/x-sentry-envelope",
          "content-length": Buffer.byteLength(body),
        },
      },
      (res) => {
        res.resume();
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            elapsed: Date.now() - started,
          }),
        );
      },
    );
    req.setTimeout(TEST_BUDGET_MS, () => {
      req.destroy();
      reject(
        new Error(
          "no response within " +
            TEST_BUDGET_MS +
            "ms (handler hung past the route deadline)",
        ),
      );
    });
    req.on("error", reject);
    req.end(body);
  });
}

function readBody(req: IncomingMessage) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

test("POST /monitoring reaches our route and times out in 5s when Sentry hangs", async () => {
  const sockets = new Set<import("node:net").Socket>();
  const ingest: Server = createServer(() => {
    // accepts, never answers
  });
  ingest.on("connection", (s) => sockets.add(s));
  await new Promise<void>((resolve) => ingest.listen(0, "127.0.0.1", resolve));
  const ingestPort = (ingest.address() as AddressInfo).port;

  process.env.APP_ENV = "prod";
  process.env.SENTRY_DSN = "http://public@127.0.0.1:" + ingestPort + "/1";
  delete process.env.NEXT_PUBLIC_SENTRY_DSN;
  const { initServerObservability } =
    await import("../src/observability/init-server");
  initServerObservability();
  const { POST } = await import("../src/app/sentry-tunnel/route");

  // Created after init, like Next's server. Stands in for the app: forwards
  // every request to our route handler.
  let appSawRequest = false;
  const app: Server = createServer(async (req, res) => {
    appSawRequest = true;
    const body = await readBody(req);
    const response = await POST(
      new Request("http://localhost" + req.url, {
        method: "POST",
        headers: { "content-type": String(req.headers["content-type"]) },
        body: new Uint8Array(body),
      }),
    );
    res.writeHead(response.status);
    res.end(await response.text());
  });
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  const appPort = (app.address() as AddressInfo).port;

  try {
    const envelope =
      '{"dsn":"http://public@127.0.0.1:' +
      ingestPort +
      '/1"}\n{"type":"event"}\n{}\n';
    const result = await post(
      "http://127.0.0.1:" + appPort + "/monitoring",
      envelope,
    );
    assert.equal(
      appSawRequest,
      true,
      "Sentry answered /monitoring before the app saw it",
    );
    assert.equal(result.status, 504);
    assert.ok(result.elapsed < 7_000, "elapsed " + result.elapsed);
  } finally {
    for (const s of sockets) s.destroy();
    app.closeAllConnections?.();
    await new Promise<void>((resolve) => app.close(() => resolve()));
    await new Promise<void>((resolve) => ingest.close(() => resolve()));
  }
});
