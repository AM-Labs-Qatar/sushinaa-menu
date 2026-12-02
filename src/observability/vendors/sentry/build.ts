import { withSentryConfig } from "@sentry/nextjs/config";
// Relative imports: next.config loads this file outside the app path-alias graph.
import { isProductionDeployment } from "../../../lib/deploy-env";
import { OBSERVABILITY_PRODUCTION_FLAG } from "../../options";
import { SENTRY_ORG, SENTRY_PROJECT } from "./project";

/**
 * Source-map / build wiring for Sentry and client production-gate bridging.
 * Outside Vercel Production, still stamps `NEXT_PUBLIC_OBSERVABILITY_PRODUCTION=0`
 * and skips uploading source maps or wrapping build plugins.
 */
export function withObservabilityConfig<C extends { env?: Record<string, string | undefined> }>(
  nextConfig: C,
): C {
  const production = isProductionDeployment();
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
