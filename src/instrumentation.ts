import { onRequestError } from "@/observability/request-error";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
    const { db } = await import("./cms/db");
    const { assertDatabaseAllowed, assertPaymentProviderAllowed } = await import("./cms/env-guard");
    assertPaymentProviderAllowed();
    await assertDatabaseAllowed(db);
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

export { onRequestError };
