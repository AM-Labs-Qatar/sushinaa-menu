/**
 * Observability policy we own (env, sampling, PII, production gate).
 * Vendor adapters map these into SDK options; callers never see the SDK shape.
 *
 * Sentry is production-only: never local, never preview, never test-dev.
 */
// Relative import: next.config loads this file outside the app path-alias graph.
import { isProductionDeployment } from "../lib/deploy-env";

/** Bridged into the client bundle by next.config (VERCEL_ENV is not public by default). */
export const OBSERVABILITY_PRODUCTION_FLAG = "NEXT_PUBLIC_OBSERVABILITY_PRODUCTION";

export function observabilityEnvironment() {
  return process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development";
}

export function observabilityDsn() {
  return process.env.NEXT_PUBLIC_SENTRY_DSN ?? process.env.SENTRY_DSN;
}

/** Hosted production sampling. Dev never enables the SDK. */
export function observabilityTracesSampleRate() {
  return 0.1;
}

/**
 * Pure production gate. Prefer this in tests.
 * `vercelEnv === "production"` (server/build) or the bridged client flag.
 */
export function observabilityProductionOnlyFor(input: {
  vercelEnv: string | undefined;
  clientProductionFlag: string | undefined;
}) {
  return input.vercelEnv === "production" || input.clientProductionFlag === "1";
}

/**
 * True only on the Vercel Production deployment of sushinaa-menu.
 * Client builds read the public flag next.config sets from VERCEL_ENV.
 */
export function observabilityProductionOnly() {
  if (isProductionDeployment()) return true;
  return observabilityProductionOnlyFor({
    vercelEnv: process.env.VERCEL_ENV,
    clientProductionFlag: process.env[OBSERVABILITY_PRODUCTION_FLAG],
  });
}

export function observabilityEnabledFor(input: {
  dsn: string | undefined;
  vercelEnv: string | undefined;
  clientProductionFlag: string | undefined;
}) {
  return Boolean(input.dsn) && observabilityProductionOnlyFor(input);
}

export function observabilityEnabled() {
  return observabilityEnabledFor({
    dsn: observabilityDsn(),
    vercelEnv: process.env.VERCEL_ENV,
    clientProductionFlag: process.env[OBSERVABILITY_PRODUCTION_FLAG],
  });
}

/** CSP additions for Session Replay — only when production observability is on. */
export function observabilityCspDirectives() {
  if (!observabilityProductionOnly()) return [] as const;
  return ["worker-src 'self' blob:"] as const;
}
