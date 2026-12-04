// Client observability is intentionally off.
//
// The browser Sentry SDK cost ~30 KB gzip on every first load and the team
// only uses server and edge reporting (src/instrumentation.ts,
// src/sentry.server.config.ts, src/sentry.edge.config.ts), so this file is
// deliberately empty: no client SDK is initialised, the root error boundary
// (src/app/global-error.tsx) does not report to Sentry, and the
// /monitoring tunnel receives no client traffic. Reintroduce a client init
// here (and the reporting call in global-error.tsx) if client error
// reporting is ever wanted back.
