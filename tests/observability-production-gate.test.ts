import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OBSERVABILITY_PRODUCTION_FLAG,
  observabilityEnabledFor,
  observabilityProductionOnlyFor,
} from "../src/observability/options";
import { withObservabilityConfig } from "../src/observability/build";

test("DSN alone does not enable observability outside production", () => {
  assert.equal(
    observabilityEnabledFor({
      dsn: "https://example@o0.ingest.sentry.io/0",
      vercelEnv: undefined,
      clientProductionFlag: undefined,
    }),
    false,
  );
  assert.equal(
    observabilityEnabledFor({
      dsn: "https://example@o0.ingest.sentry.io/0",
      vercelEnv: "preview",
      clientProductionFlag: undefined,
    }),
    false,
  );
  assert.equal(
    observabilityProductionOnlyFor({
      vercelEnv: "preview",
      clientProductionFlag: undefined,
    }),
    false,
  );
});

test("production gate requires both production and a DSN", () => {
  assert.equal(
    observabilityProductionOnlyFor({
      vercelEnv: "production",
      clientProductionFlag: undefined,
    }),
    true,
  );
  assert.equal(
    observabilityEnabledFor({
      dsn: undefined,
      vercelEnv: "production",
      clientProductionFlag: undefined,
    }),
    false,
  );
  assert.equal(
    observabilityEnabledFor({
      dsn: "https://example@o0.ingest.sentry.io/0",
      vercelEnv: "production",
      clientProductionFlag: undefined,
    }),
    true,
  );
  assert.equal(
    observabilityEnabledFor({
      dsn: "https://example@o0.ingest.sentry.io/0",
      vercelEnv: undefined,
      clientProductionFlag: "1",
    }),
    true,
  );
  assert.equal(
    observabilityEnabledFor({
      dsn: "https://example@o0.ingest.sentry.io/0",
      vercelEnv: undefined,
      clientProductionFlag: "0",
    }),
    false,
  );
});

test("withObservabilityConfig bridges non-production flag as 0 and keeps other fields intact", () => {
  const prevVercelEnv = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = "preview";
  try {
    const input: { poweredByHeader: boolean; env: Record<string, string | undefined> } = {
      poweredByHeader: false,
      env: { EXISTING: "yes" },
    };
    const out = withObservabilityConfig(input);
    assert.equal(out.poweredByHeader, false);
    assert.equal(out.env.EXISTING, "yes");
    assert.equal(out.env[OBSERVABILITY_PRODUCTION_FLAG], "0");
  } finally {
    if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercelEnv;
  }
});
