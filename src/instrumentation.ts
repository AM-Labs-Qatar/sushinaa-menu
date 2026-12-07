import { onRequestError } from "@/observability/request-error";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
    const { assertRuntimeIdentity } = await import("./cms/env-guard");
    await assertRuntimeIdentity(undefined, { requirePeerFingerprint: false });
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

export { onRequestError };
