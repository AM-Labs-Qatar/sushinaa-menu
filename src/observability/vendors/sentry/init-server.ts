import * as Sentry from "@sentry/nextjs";
import { OBSERVABILITY_TUNNEL_PATH } from "@/observability/tunnel";
import { sentrySharedInitFields } from "@/observability/vendors/sentry/shared-init";

export function initServerObservability() {
  Sentry.init({
    ...sentrySharedInitFields(),
    integrations: [
      // intercept: false. By default Sentry's node:http hook answers /monitoring before
      // the app runs, with a forwarder that has no body-read timeout and a fixed 30s
      // upstream abort, so Vercel killed it at the 10s cap. Our route handles it.
      Sentry.serveTunnelIntegration({
        path: OBSERVABILITY_TUNNEL_PATH,
        intercept: false,
      }),
    ],
  });
}
