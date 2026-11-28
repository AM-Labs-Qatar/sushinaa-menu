import * as Sentry from "@sentry/nextjs";
import { OBSERVABILITY_TUNNEL_PATH } from "@/observability/tunnel";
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

/** Client-only Next router hook — not available on the edge SDK entry. */
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
