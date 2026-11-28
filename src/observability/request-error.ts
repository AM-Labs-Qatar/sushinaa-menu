/**
 * Next `onRequestError` hook — owned name, vendor implementation underneath.
 * Kept out of the shared capture module so edge builds do not pull client-only exports.
 */
import * as Sentry from "@sentry/nextjs";

export const onRequestError = Sentry.captureRequestError;
