// Vendor seam: app routes must not import @sentry/* directly.
import * as Sentry from "@sentry/nextjs";
import {
  dsnToString,
  getEnvelopeEndpointWithUrlEncodedAuth,
  makeDsn,
} from "@sentry/core";

/**
 * Forward a buffered Sentry envelope to Sentry's ingest, with our own
 * AbortSignal on the upstream fetch.
 *
 * Sentry's tunnel handler (@sentry/nextjs/tunnel) puts its own fixed 30s
 * AbortSignal on the upstream fetch and ignores the caller's signal, so it
 * cannot be cancelled sooner. This mirrors its checks: the envelope header's
 * DSN must be the server SDK's own DSN (the only DSN serveTunnelIntegration
 * allows here), and the same client and IP headers are passed on.
 */
const FORWARDED_HEADERS = [
  "cf-connecting-ip",
  "x-vercel-forwarded-for",
  "x-forwarded-for",
  "user-agent",
  "sec-ch-ua",
  "sec-ch-ua-model",
  "sec-ch-ua-platform",
  "sec-ch-ua-platform-version",
  "origin",
  "referer",
];
const RESPONSE_HEADERS = [
  "content-type",
  "retry-after",
  "x-sentry-rate-limits",
];

function forwardHeaders(request: Request) {
  const headers = new Headers({
    "content-type": "application/x-sentry-envelope",
  });
  const ip = ["cf-connecting-ip", "x-vercel-forwarded-for", "x-forwarded-for"]
    .map((name) => request.headers.get(name))
    .find(Boolean);
  if (ip) headers.set("x-sentry-forwarded-for", ip);
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

export async function forwardEnvelopeToVendor(
  request: Request,
  body: ArrayBuffer,
  signal: AbortSignal,
): Promise<Response> {
  const ownDsn = Sentry.getClient()?.getDsn();
  if (!ownDsn) return new Response("Tunnel not configured", { status: 500 });

  const bytes = new Uint8Array(body);
  const newline = bytes.indexOf(10);
  const headerLine = newline === -1 ? bytes : bytes.subarray(0, newline);
  let envelopeDsn: unknown;
  try {
    envelopeDsn = JSON.parse(new TextDecoder().decode(headerLine))?.dsn;
  } catch {
    return new Response("Invalid envelope", { status: 400 });
  }
  if (typeof envelopeDsn !== "string" || !envelopeDsn) {
    return new Response("Invalid envelope: missing DSN", { status: 400 });
  }
  const parsed = makeDsn(envelopeDsn);
  if (!parsed || dsnToString(parsed) !== dsnToString(ownDsn)) {
    return new Response("DSN not allowed", { status: 403 });
  }

  const url = getEnvelopeEndpointWithUrlEncodedAuth(parsed);
  try {
    const response = await Sentry.suppressTracing(() =>
      fetch(url, {
        method: "POST",
        headers: forwardHeaders(request),
        body: bytes,
        signal,
      }),
    );
    const out = new Headers();
    for (const name of RESPONSE_HEADERS) {
      const value = response.headers.get(name);
      if (value) out.set(name, value);
    }
    return new Response(response.body, {
      status: response.status,
      headers: out,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    return new Response("Failed to forward envelope to Sentry", {
      status: 502,
    });
  }
}
