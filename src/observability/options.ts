/**
 * Observability policy we own (env, sampling, PII, production gate).
 * Vendor adapters map these into SDK options; callers never see the SDK shape.
 */
// Relative import: next.config loads this file outside the app path-alias graph.
import { appEnvOrNull, type AppEnv } from "../lib/runtime-env";
import { isObservabilityTunnelPath } from "./tunnel";

/** Bridged into the client bundle by next.config. APP_ENV is not public. */
export const OBSERVABILITY_PRODUCTION_FLAG =
  "NEXT_PUBLIC_OBSERVABILITY_PRODUCTION";

export function observabilityEnvironment() {
  return process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development";
}

export function observabilityDsn() {
  return process.env.NEXT_PUBLIC_SENTRY_DSN ?? process.env.SENTRY_DSN;
}

/** Hosted production sampling for normal routes. Dev never enables the SDK. */
export function observabilityTracesSampleRate() {
  return 0.1;
}

/** Reduced rate for high-frequency read-only polling GETs (error capture stays 100%). */
export const OBSERVABILITY_POLL_SAMPLE_RATE = 0.01;

export type TraceSamplingInput = {
  name?: string;
  attributes?: Record<string, unknown>;
};

function extractTraceTarget(input: TraceSamplingInput): {
  method: string | null;
  pathname: string;
} {
  const attrs = input.attributes ?? {};
  const attrMethod =
    typeof attrs["http.request.method"] === "string"
      ? attrs["http.request.method"].toUpperCase()
      : typeof attrs["http.method"] === "string"
        ? attrs["http.method"].toUpperCase()
        : null;
  const rawPath =
    typeof attrs["url.path"] === "string"
      ? attrs["url.path"]
      : typeof attrs["http.target"] === "string"
        ? attrs["http.target"]
        : typeof attrs["http.route"] === "string"
          ? attrs["http.route"]
          : "";
  if (rawPath) {
    return { method: attrMethod, pathname: rawPath.split("?", 1)[0] || "/" };
  }
  const name = (input.name ?? "").trim();
  const match = name.match(
    /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)/i,
  );
  if (match) {
    const raw = match[2];
    const pathname = raw.startsWith("http")
      ? new URL(raw).pathname
      : raw.split("?", 1)[0];
    return {
      method: attrMethod ?? match[1].toUpperCase(),
      pathname: pathname || "/",
    };
  }
  if (name.startsWith("/")) {
    return { method: attrMethod, pathname: name.split("?", 1)[0] || "/" };
  }
  return { method: attrMethod, pathname: "" };
}

/**
 * Pure trace sampling policy. Errors (captureException / onRequestError) are
 * never affected — only performance transaction spans are filtered or downsampled.
 * Returns `inheritParent: false` for noise routes so an incoming sampled header
 * from a browser tab cannot force a tunnel, SSE, media, or poll trace.
 */
export function observabilityTraceDecisionFor(input: TraceSamplingInput): {
  sampleRate: number;
  inheritParent: boolean;
} {
  const { method, pathname } = extractTraceTarget(input);
  if (
    pathname &&
    (isObservabilityTunnelPath(pathname) ||
      pathname === "/sentry-tunnel" ||
      pathname.startsWith("/sentry-tunnel/") ||
      pathname === "/api/admin/orders/events" ||
      pathname.startsWith("/api/media/"))
  ) {
    return { sampleRate: 0, inheritParent: false };
  }
  const isGet = method === "GET" || method === "HEAD";
  if (
    isGet &&
    (pathname === "/api/admin/orders" ||
      /^\/api\/orders\/[^/]+$/.test(pathname))
  ) {
    return { sampleRate: OBSERVABILITY_POLL_SAMPLE_RATE, inheritParent: false };
  }
  return { sampleRate: observabilityTracesSampleRate(), inheritParent: true };
}

/**
 * Pure production gate. Prefer this in tests.
 */
export function observabilityProductionOnlyFor(input: {
  appEnv: AppEnv | null;
  clientProductionFlag: string | undefined;
}) {
  return input.appEnv === "prod" || input.clientProductionFlag === "1";
}

export function observabilityProductionOnly() {
  return observabilityProductionOnlyFor({
    appEnv: appEnvOrNull(),
    clientProductionFlag: process.env.NEXT_PUBLIC_OBSERVABILITY_PRODUCTION,
  });
}

export function observabilityEnabledFor(input: {
  dsn: string | undefined;
  appEnv: AppEnv | null;
  clientProductionFlag: string | undefined;
}) {
  return Boolean(input.dsn) && observabilityProductionOnlyFor(input);
}

export function observabilityEnabled() {
  return observabilityEnabledFor({
    dsn: observabilityDsn(),
    appEnv: appEnvOrNull(),
    clientProductionFlag: process.env.NEXT_PUBLIC_OBSERVABILITY_PRODUCTION,
  });
}
