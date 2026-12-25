import {
  observabilityDsn,
  observabilityEnabled,
  observabilityEnvironment,
  observabilityTraceDecisionFor,
} from "@/observability/options";

type SentryTraceSamplingContext = {
  name?: string;
  attributes?: Record<string, unknown>;
  inheritOrSampleWith: (fallbackSampleRate: number) => number;
};

/** Map our policy into the Sentry init fields the SDK documents. */
export function sentrySharedInitFields() {
  return {
    dsn: observabilityDsn(),
    enabled: observabilityEnabled(),
    environment: observabilityEnvironment(),
    tracesSampler: (context: SentryTraceSamplingContext) => {
      const decision = observabilityTraceDecisionFor({
        name: context.name,
        attributes: context.attributes,
      });
      return decision.inheritParent
        ? context.inheritOrSampleWith(decision.sampleRate)
        : decision.sampleRate;
    },
    // Phone / payment flows — do not attach IP or identity by default.
    sendDefaultPii: false,
  } as const;
}
