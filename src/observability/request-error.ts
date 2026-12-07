/**
 * Next `onRequestError` hook — owned name, vendor implementation underneath.
 * Kept out of the shared capture module so edge builds do not pull client-only exports.
 */
export { onRequestError } from "./vendors/sentry/request-error";
