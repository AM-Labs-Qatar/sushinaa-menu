import { test } from "node:test";
import assert from "node:assert/strict";
import {
  observabilityEnabledFor,
  observabilityProductionOnlyFor,
} from "../src/observability/options";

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
});
