import { withSentryConfig } from "@sentry/nextjs/config";
// Relative imports: next.config loads this file outside the app path-alias graph.
import { isProductionDeployment } from "../../../lib/deploy-env";
import { SENTRY_ORG, SENTRY_PROJECT } from "./project";

/**
 * Source-map / build wiring for Sentry.
 * No-op outside Vercel Production — preview and local builds stay clean.
 */
export function withObservabilityConfig<C>(nextConfig: C): C {
  if (!isProductionDeployment()) {
    return nextConfig;
  }

  return withSentryConfig(nextConfig, {
    org: SENTRY_ORG,
    project: SENTRY_PROJECT,
    authToken: process.env.SENTRY_AUTH_TOKEN,
    silent: !process.env.CI,
    widenClientFileUpload: true,
  });
}
