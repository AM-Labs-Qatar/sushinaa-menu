import { withSentryConfig } from "@sentry/nextjs/config";
// Relative imports: next.config loads this file outside the app path-alias graph.
import { appEnvOrNull } from "../../../lib/runtime-env";
import { OBSERVABILITY_PRODUCTION_FLAG } from "../../options";
import { SENTRY_ORG, SENTRY_PROJECT } from "./project";

/**
 * Source-map / build wiring for Sentry and client production-gate bridging.
 */
export function withObservabilityConfig<C extends { env?: Record<string, string | undefined> }>(
  nextConfig: C,
): C {
  const production = appEnvOrNull() === "prod";
  const bridged = {
    ...nextConfig,
    env: {
      ...nextConfig.env,
      [OBSERVABILITY_PRODUCTION_FLAG]: production ? "1" : "0",
    },
  } as C;

  if (!production) {
    return bridged;
  }

  return withSentryConfig(bridged, {
    org: SENTRY_ORG,
    project: SENTRY_PROJECT,
    authToken: process.env.SENTRY_AUTH_TOKEN,
    silent: !process.env.CI,
    widenClientFileUpload: true,
    sourcemaps: {
      deleteSourcemapsAfterUpload: true,
    },
  });
}
