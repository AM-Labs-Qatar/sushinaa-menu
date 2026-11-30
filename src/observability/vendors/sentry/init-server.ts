import * as Sentry from "@sentry/nextjs";
import { OBSERVABILITY_TUNNEL_PATH } from "@/observability/tunnel";
import { sentrySharedInitFields } from "@/observability/vendors/sentry/shared-init";

export function initServerObservability() {
  Sentry.init({
    ...sentrySharedInitFields(),
    integrations: [
      Sentry.serveTunnelIntegration({ path: OBSERVABILITY_TUNNEL_PATH }),
    ],
  });
}
