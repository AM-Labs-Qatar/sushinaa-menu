/**
 * Observability policy we own (env, sampling, PII, production gate).
 * Vendor adapters map these into SDK options; callers never see the SDK shape.
 */
// Relative import: next.config loads this file outside the app path-alias graph.
import { appEnvOrNull, type AppEnv } from "../lib/runtime-env";

/** Bridged into the client bundle by next.config. APP_ENV is not public. */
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
