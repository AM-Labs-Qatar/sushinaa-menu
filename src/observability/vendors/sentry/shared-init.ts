import {
  observabilityDsn,
  observabilityEnabled,
  observabilityEnvironment,
  observabilityTracesSampleRate,
} from "@/observability/options";

/** Map our policy into the Sentry init fields the SDK documents. */
export function sentrySharedInitFields() {
  return {
    dsn: observabilityDsn(),
    enabled: observabilityEnabled(),
    environment: observabilityEnvironment(),
    tracesSampleRate: observabilityTracesSampleRate(),
    // Phone / payment flows — do not attach IP or identity by default.
    sendDefaultPii: false,
  } as const;
}
