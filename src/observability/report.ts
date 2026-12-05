/**
 * App-facing error reporting. Call sites must not import the vendor SDK.
 */
import { captureException } from "@/observability/vendors/sentry/capture";

export function reportError(error: unknown) {
  captureException(error);
}
