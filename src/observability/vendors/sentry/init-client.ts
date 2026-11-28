import * as Sentry from "@sentry/nextjs";
import { OBSERVABILITY_TUNNEL_PATH } from "@/observability/tunnel";
import { captureRouterTransitionStart } from "@/observability/vendors/sentry/capture";
import { sentrySharedInitFields } from "@/observability/vendors/sentry/shared-init";

export function initClientObservability() {
  Sentry.init({
    ...sentrySharedInitFields(),
    tunnel: OBSERVABILITY_TUNNEL_PATH,
    integrations: [Sentry.replayIntegration()],
    replaysSessionSampleRate: 0.1,
    replaysOnErrorSampleRate: 1,
  });
}

export { captureRouterTransitionStart as onRouterTransitionStart };
