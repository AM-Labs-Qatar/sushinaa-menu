/**
 * Next config wrap for observability (source maps, build-time wiring).
 * App build config talks to us, not the vendor package.
 * Relative re-export: next.config loads this outside the app path-alias graph.
 */
export { withObservabilityConfig } from "./vendors/sentry/build";
