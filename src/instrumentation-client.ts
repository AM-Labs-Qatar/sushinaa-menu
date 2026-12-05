import {
  initClientObservability,
  onRouterTransitionStart,
} from "@/observability/init-client";

initClientObservability();

export { onRouterTransitionStart };
