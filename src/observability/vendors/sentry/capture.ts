import * as Sentry from "@sentry/nextjs";

/** Shared exception capture — safe for client, server, and edge. */
export function captureException(error: unknown) {
  Sentry.captureException(error);
}
