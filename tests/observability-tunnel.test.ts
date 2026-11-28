import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OBSERVABILITY_TUNNEL_PATH,
  isObservabilityTunnelPath,
} from "../src/observability/tunnel";
import { proxy } from "../src/proxy";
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
