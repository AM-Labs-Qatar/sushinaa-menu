import { PaymentModeMismatchError } from "@/ordering/payment-gateway/errors";
import { loggedModeValue, paymentLog } from "@/ordering/payment-log";

const MODE_KEYS = new Set([
  "istestmode",
  "issandboxmode",
  "is_test_mode",
  "is_sandbox_mode",
]);
const SIGNED_SKIP = new Set(["productdetail", "signature", "checksumhash"]);

function isSignedField(key: string) {
  return !SIGNED_SKIP.has(key) && !key.startsWith("productdetail");
}

function parseModeFlagValue(
  raw: string,
  eventKind: "callback" | "webhook",
): "test" | "live" | "invalid" {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes")
    return "test";
  // Webhook docs: isTestMode "1 = Test, any other value = Live".
  if (eventKind === "webhook") return "live";
  if (normalized === "0" || normalized === "false" || normalized === "no")
    return "live";
  return "invalid";
}

export function extractSignedModeFlag(
  fields: Record<string, string>,
  eventKind: "callback" | "webhook" = "callback",
): "test" | "live" | "missing" | "conflict" {
  let detected: "test" | "live" | null = null;
  for (const [key, value] of Object.entries(fields)) {
    if (!isSignedField(key)) continue;
    if (!MODE_KEYS.has(key.toLowerCase())) continue;
    const parsed = parseModeFlagValue(value, eventKind);
    if (parsed === "invalid") return "conflict";
    if (detected !== null && detected !== parsed) return "conflict";
    detected = parsed;
  }
  return detected ?? "missing";
}

export function assertSadadModeFlag(params: {
  expectedMode: "live" | "test";
  signedFields: Record<string, string>;
  orderId: string;
  reference: string;
  amountMinor: number;
  eventKind: "callback" | "webhook";
}) {
  const flag = extractSignedModeFlag(params.signedFields, params.eventKind);
  if (flag === params.expectedMode) return;
  // A webhook without isTestMode is live per the docs; test mode still needs an explicit 1.
  if (
    flag === "missing" &&
    params.eventKind === "webhook" &&
    params.expectedMode === "live"
  )
    return;
  // Sadad's browser return carries no mode flag (prod callback, 2 Dec). The checksum
  // signed with this deployment's own key is the identity, so only an explicit
  // contrary or conflicting flag rejects a callback.
  if (flag === "missing" && params.eventKind === "callback") return;

  const isProd = params.expectedMode === "live";
  const attention = isProd
    ? ("mode_mismatch" as const)
    : ("live_money_in_dev" as const);
  const event = isProd
    ? ("payment.mode_mismatch" as const)
    : ("payment.live_money_in_dev" as const);
  const reason =
    flag === "conflict"
      ? "conflicting_mode_flags"
      : flag === "missing"
        ? "missing_mode_flag"
        : isProd
          ? "test_flag_in_prod"
          : "live_flag_in_dev";

  const isTestMode = isSignedField("isTestMode")
    ? loggedModeValue(params.signedFields.isTestMode)
    : undefined;
  const issandboxmode = isSignedField("issandboxmode")
    ? loggedModeValue(params.signedFields.issandboxmode)
    : undefined;

  paymentLog("error", {
    event,
    orderId: params.orderId,
    provider: "sadad",
    outcome: "rejected",
    amountMinor: params.amountMinor,
    reason,
    ...(isTestMode ? { isTestMode } : {}),
    ...(issandboxmode ? { issandboxmode } : {}),
  });

  throw new PaymentModeMismatchError({
    orderId: params.orderId,
    provider: "sadad",
    reference: params.reference,
    amountMinor: params.amountMinor,
    eventKind: params.eventKind,
    attention,
    event,
    reason,
  });
}
