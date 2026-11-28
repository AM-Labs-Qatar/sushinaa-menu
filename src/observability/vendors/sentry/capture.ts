import * as Sentry from "@sentry/nextjs";

export function captureException(error: unknown) {
  Sentry.captureException(error);
}

export const captureRequestError = Sentry.captureRequestError;
export const captureRouterTransitionStart = Sentry.captureRouterTransitionStart;
