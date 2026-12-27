import { createHash } from "node:crypto";
import { appEnv } from "./runtime-env";

export function isProductionDeployment() {
  return appEnv() === "prod";
}

function stripTrailingDots(host: string) {
  return host.replace(/\.+$/, "").toLowerCase();
}

export function databaseHost(url: string | undefined): string | null {
  if (!url || url.startsWith("file:")) return null;
  try {
    return (
      stripTrailingDots(new URL(url.replace(/^libsql:/i, "https:")).hostname) ||
      null
    );
  } catch {
    return null;
  }
}

export function sadadKeyFingerprint(secretKey: string): string {
  return createHash("sha256").update(secretKey.trim(), "utf8").digest("hex");
}

export function isValidFingerprint(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** Powered by AM Labs — shown on every deployment (menu, order, admin, test-dev). */
export function showAmLabsCredit() {
  return true;
}
