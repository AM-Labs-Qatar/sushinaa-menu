import { forwardEnvelopeToVendor } from "@/observability/vendors/sentry/tunnel";

/**
 * Sentry tunnel with a hard time budget.
 *
 * On Vercel, @sentry/nextjs generates app/sentry-tunnel/route.js and rewrites
 * envelope POSTs (content-type application/x-sentry-envelope), including the
 * browser's POST /monitoring, to it. A route file here replaces the generated
 * one. Sentry's forwarder only puts a 30s AbortSignal on the upstream fetch;
 * reading the incoming envelope body has no timeout, so a stalled upload can
 * hold the function until Vercel's 300s limit.
 *
 * Here the incoming body read races a 5s deadline, and the upstream forward
 * runs under an AbortController that is aborted at the same deadline, so the
 * upstream request is cancelled rather than left running. Timeouts answer 504.
 */
export const TUNNEL_TIMEOUT_MS = 5_000;

/** Vercel function limit for this route, in seconds. Backstop for the timeouts above. */
export const maxDuration = 10;

class TunnelTimeout extends Error {}

function deadline(ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TunnelTimeout()), ms);
  });
  return { promise, clear: () => clearTimeout(timer) };
}

function gatewayTimeout() {
  return new Response("Sentry tunnel timed out", {
    status: 504,
    headers: { "cache-control": "no-store" },
  });
}

export async function POST(request: Request): Promise<Response> {
  const limit = deadline(TUNNEL_TIMEOUT_MS);
  const upstreamAbort = new AbortController();
  try {
    const body = await Promise.race([request.arrayBuffer(), limit.promise]);
    const headers = new Headers(request.headers);
    headers.set("content-length", String(body.byteLength));
    const buffered = new Request(request.url, {
      method: "POST",
      headers,
      body,
    });
    const upstream = Promise.resolve(
      forwardEnvelopeToVendor(buffered, body, upstreamAbort.signal),
    );
    upstream.catch(() => {});
    return await Promise.race([upstream, limit.promise]);
  } catch (error) {
    if (error instanceof TunnelTimeout) {
      // Cancel the upstream Sentry request instead of leaving it running.
      upstreamAbort.abort();
      return gatewayTimeout();
    }
    return new Response("Sentry tunnel failed", { status: 502 });
  } finally {
    limit.clear();
  }
}
