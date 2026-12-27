import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OBSERVABILITY_TUNNEL_PATH,
  isObservabilityTunnelPath,
} from "../src/observability/tunnel";
import { config, proxy } from "../src/proxy";
import { NextRequest } from "next/server";

function request(path: string) {
  return new NextRequest(new URL(path, "https://menu.sushinaa.qa"), {
    headers: { host: "menu.sushinaa.qa" },
  });
}

test("tunnel path is owned once and matches slash variants", () => {
  assert.equal(OBSERVABILITY_TUNNEL_PATH, "/monitoring");
  assert.equal(isObservabilityTunnelPath("/monitoring"), true);
  assert.equal(isObservabilityTunnelPath("/monitoring/"), true);
  assert.equal(isObservabilityTunnelPath("/monitoring/extra"), true);
  assert.equal(isObservabilityTunnelPath("/menu"), false);
});

test("proxy does not trailing-slash redirect the observability tunnel", () => {
  const res = proxy(request("/monitoring/"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("location"), null);
});

test("proxy matcher skips Sentry tunnel paths while keeping normal routes", () => {
  const patterns = config.matcher.map((pattern) => new RegExp(`^${pattern}$`));
  const matches = (pathname: string) =>
    patterns.some((re) => re.test(pathname));

  for (const skipped of [
    OBSERVABILITY_TUNNEL_PATH,
    `${OBSERVABILITY_TUNNEL_PATH}/`,
    `${OBSERVABILITY_TUNNEL_PATH}/extra`,
    "/sentry-tunnel",
    "/sentry-tunnel/",
  ]) {
    assert.equal(
      matches(skipped),
      false,
      `expected matcher to skip ${skipped}`,
    );
  }

  for (const matched of [
    "/",
    "/west-bay",
    "/admin",
    "/login",
    "/monitoring-status",
  ]) {
    assert.equal(
      matches(matched),
      true,
      `expected matcher to include ${matched}`,
    );
  }
});
