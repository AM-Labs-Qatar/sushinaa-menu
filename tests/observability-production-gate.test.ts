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
      appEnv: null,
      clientProductionFlag: undefined,
    }),
    false,
  );
  assert.equal(
    observabilityEnabledFor({
      dsn: "https://example@o0.ingest.sentry.io/0",
      appEnv: "dev",
      clientProductionFlag: undefined,
    }),
    false,
  );
  assert.equal(
    observabilityProductionOnlyFor({
      appEnv: "dev",
      clientProductionFlag: undefined,
    }),
    false,
  );
});

test("production gate requires both production and a DSN", () => {
  assert.equal(
    observabilityProductionOnlyFor({
      appEnv: "prod",
      clientProductionFlag: undefined,
    }),
    true,
  );
  assert.equal(
    observabilityEnabledFor({
      dsn: undefined,
      appEnv: "prod",
      clientProductionFlag: undefined,
    }),
    false,
  );
  assert.equal(
    observabilityEnabledFor({
      dsn: "https://example@o0.ingest.sentry.io/0",
      appEnv: "prod",
      clientProductionFlag: undefined,
    }),
    true,
  );
  assert.equal(
    observabilityEnabledFor({
      dsn: "https://example@o0.ingest.sentry.io/0",
      appEnv: null,
      clientProductionFlag: "1",
    }),
    true,
  );
  assert.equal(
    observabilityEnabledFor({
      dsn: "https://example@o0.ingest.sentry.io/0",
      appEnv: null,
      clientProductionFlag: "0",
    }),
    false,
  );
});

test("withObservabilityConfig bridges non-production flag as 0 and keeps other fields intact", () => {
  const prevVercelEnv = process.env.VERCEL_ENV;
  const prevAppEnv = process.env.APP_ENV;
  const prevVercel = process.env.VERCEL;
  process.env.VERCEL = "1";
  process.env.VERCEL_ENV = "production";
  process.env.APP_ENV = "dev";
  try {
    const input: {
      poweredByHeader: boolean;
      env: Record<string, string | undefined>;
    } = {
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
    if (prevAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = prevAppEnv;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});
