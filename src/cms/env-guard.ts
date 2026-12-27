import type { DbClient } from "./sql";
import {
  databaseHost,
  isValidFingerprint,
  sadadKeyFingerprint,
} from "@/lib/deploy-env";
import { resolveAppEnv, type AppEnv } from "@/lib/runtime-env";
import { OrderError } from "@/ordering/errors";

export type EffectivePaymentProvider = "mock" | "pay_at_pickup" | "sadad";
export type SadadMode = "live" | "test";

export type EnvMarkerRow = {
  environment: string | null;
  sadadMode: string | null;
  sadadKeyFp: string | null;
  sadadPeerFp: string | null;
};

export type IdentityFacts = {
  env: Record<string, string | undefined>;
  databaseUrl: string;
  marker: EnvMarkerRow | null;
  requirePeerFingerprint?: boolean;
};

export type RuntimeIdentity = {
  appEnv: AppEnv;
  databaseUrl: string;
  paymentProvider: EffectivePaymentProvider;
  sadadMode: SadadMode | null;
  marker: EnvMarkerRow;
};

export class RuntimeIdentityError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RuntimeIdentityError";
  }
}

function trim(value: string | undefined): string {
  return value?.trim() ?? "";
}

function resolveEffectiveProvider(
  env: Record<string, string | undefined>,
  appEnv: AppEnv,
): EffectivePaymentProvider {
  const explicit = trim(env.PAYMENT_PROVIDER).toLowerCase();
  const sadadComplete = Boolean(
    trim(env.SADAD_SECRET_KEY) &&
    trim(env.SADAD_MERCHANT_ID) &&
    trim(env.SADAD_PUBLIC_ORIGIN),
  );
  if (explicit === "mock") return "mock";
  if (explicit === "pay_at_pickup" || explicit === "counter")
    return "pay_at_pickup";
  if (explicit === "sadad") {
    if (!sadadComplete) {
      throw new RuntimeIdentityError(
        "SADAD_CONFIG_INCOMPLETE",
        "Sadad configuration is incomplete for PAYMENT_PROVIDER=sadad.",
      );
    }
    return "sadad";
  }
  if (explicit !== "") {
    throw new RuntimeIdentityError(
      "PAYMENT_PROVIDER_INVALID",
      "PAYMENT_PROVIDER must be mock, pay_at_pickup, or sadad.",
    );
  }
  if (appEnv === "prod") return "pay_at_pickup";
  return sadadComplete ? "sadad" : "mock";
}

export function validateSadadPublicOrigin(
  appEnv: AppEnv,
  origin: string | undefined,
  requirePresent: boolean,
): string | null {
  const trimmed = trim(origin);
  if (!trimmed) {
    return requirePresent ? "SADAD_ORIGIN_MISSING" : null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "SADAD_ORIGIN_INVALID";
  }
  const host = parsed.hostname.replace(/\.+$/, "").toLowerCase();
  if (!host) return "SADAD_ORIGIN_INVALID";

  const isSushinaa = host === "sushinaa.qa" || host.endsWith(".sushinaa.qa");
  if (appEnv === "prod") {
    if (
      parsed.protocol !== "https:" ||
      !host.endsWith(".sushinaa.qa") ||
      host.length <= ".sushinaa.qa".length
    ) {
      return "SADAD_ORIGIN_MISMATCH";
    }
    return null;
  }
  if (isSushinaa) {
    return "SADAD_ORIGIN_MISMATCH";
  }
  if (appEnv === "dev") {
    const isLocalhost =
      host === "localhost" &&
      (parsed.protocol === "http:" || parsed.protocol === "https:");
    const isVercelApp =
      parsed.protocol === "https:" &&
      host.endsWith(".vercel.app") &&
      host.length > ".vercel.app".length;
    if (!isLocalhost && !isVercelApp) {
      return "SADAD_ORIGIN_MISMATCH";
    }
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "SADAD_ORIGIN_MISMATCH";
  }
  return null;
}

function parseSadadModeEnv(
  env: Record<string, string | undefined>,
): SadadMode | null {
  const raw = trim(env.SADAD_MODE).toLowerCase();
  if (!raw) return null;
  if (raw === "live" || raw === "test") return raw;
  throw new RuntimeIdentityError(
    "SADAD_MODE_INVALID",
    "SADAD_MODE must be live or test.",
  );
}

function checkPreDbEnv(
  env: Record<string, string | undefined>,
  databaseUrl: string,
) {
  let resolvedEnv: AppEnv;
  try {
    resolvedEnv = resolveAppEnv(env, databaseUrl);
  } catch (error) {
    throw new RuntimeIdentityError(
      "ENV_IDENTITY_INVALID",
      error instanceof Error ? error.message : "Invalid runtime environment.",
    );
  }
  const provider = resolveEffectiveProvider(env, resolvedEnv);
  if (resolvedEnv === "prod" && provider === "mock") {
    throw new RuntimeIdentityError(
      "PROD_MOCK_FORBIDDEN",
      "Production must not use a mock payment provider.",
    );
  }
  const originError = validateSadadPublicOrigin(
    resolvedEnv,
    env.SADAD_PUBLIC_ORIGIN,
    provider === "sadad",
  );
  if (originError) {
    throw new RuntimeIdentityError(
      originError,
      `Invalid SADAD_PUBLIC_ORIGIN (${originError}).`,
    );
  }
  const sadadModeEnv = parseSadadModeEnv(env);
  if (resolvedEnv === "prod" && sadadModeEnv !== "live") {
    throw new RuntimeIdentityError(
      "SADAD_MODE_MISMATCH",
      "Production requires SADAD_MODE=live.",
    );
  }
  if (resolvedEnv === "dev" && sadadModeEnv !== "test") {
    throw new RuntimeIdentityError(
      "SADAD_MODE_MISMATCH",
      "Dev requires SADAD_MODE=test.",
    );
  }
  if (resolvedEnv === "local") {
    if (sadadModeEnv === "live") {
      throw new RuntimeIdentityError(
        "SADAD_MODE_MISMATCH",
        "Local cannot use SADAD_MODE=live.",
      );
    }
    if (provider === "sadad" && sadadModeEnv !== "test") {
      throw new RuntimeIdentityError(
        "SADAD_MODE_MISMATCH",
        "Local Sadad requires SADAD_MODE=test.",
      );
    }
  }
  return { resolvedEnv, provider, sadadModeEnv };
}

function assertMarkerFingerprints(
  marker: EnvMarkerRow,
  currentFp: string | null,
  requireCurrent: boolean,
  requirePeerFingerprint: boolean,
) {
  if (marker.sadadKeyFp == null) {
    throw new RuntimeIdentityError(
      "SADAD_KEY_FINGERPRINT_MISSING",
      "Sadad key fingerprint must be configured in env_marker.",
    );
  }
  if (!isValidFingerprint(marker.sadadKeyFp)) {
    throw new RuntimeIdentityError(
      "SADAD_KEY_FINGERPRINT_INVALID",
      "Sadad key fingerprints in env_marker are malformed.",
    );
  }
  if (marker.sadadPeerFp == null) {
    if (requirePeerFingerprint) {
      throw new RuntimeIdentityError(
        "SADAD_KEY_FINGERPRINT_MISSING",
        "Sadad key fingerprints must both be configured in env_marker.",
      );
    }
  } else {
    if (!isValidFingerprint(marker.sadadPeerFp)) {
      throw new RuntimeIdentityError(
        "SADAD_KEY_FINGERPRINT_INVALID",
        "Sadad key fingerprints in env_marker are malformed.",
      );
    }
    if (marker.sadadKeyFp === marker.sadadPeerFp) {
      throw new RuntimeIdentityError(
        "SADAD_KEY_FINGERPRINT_COLLISION",
        "Sadad key fingerprint and peer fingerprint must differ.",
      );
    }
  }
  if (requireCurrent || currentFp !== null) {
    if (!currentFp || currentFp !== marker.sadadKeyFp) {
      throw new RuntimeIdentityError(
        "SADAD_KEY_FINGERPRINT_MISMATCH",
        "SADAD_KEY_FINGERPRINT_MISMATCH",
      );
    }
  }
}

/** Pure runtime identity validator. Never echoes raw keys or full fingerprints. */
export function evaluateRuntimeIdentity(facts: IdentityFacts): RuntimeIdentity {
  const { resolvedEnv, provider, sadadModeEnv } = checkPreDbEnv(
    facts.env,
    facts.databaseUrl,
  );
  const marker = facts.marker;
  if (!marker || !marker.environment) {
    throw new RuntimeIdentityError(
      "ENV_MARKER_MISSING",
      "env_marker row is missing.",
    );
  }

  const secretKey = trim(facts.env.SADAD_SECRET_KEY);
  const currentFp = secretKey ? sadadKeyFingerprint(secretKey) : null;
  const requirePeer = facts.requirePeerFingerprint ?? true;

  if (resolvedEnv === "prod") {
    if (marker.environment !== "production") {
      throw new RuntimeIdentityError(
        "ENV_MARKER_MISMATCH",
        "Production requires the production marker.",
      );
    }
    if (marker.sadadMode !== "live") {
      throw new RuntimeIdentityError(
        "SADAD_MODE_MISMATCH",
        "Production marker requires sadad_mode=live.",
      );
    }
    assertMarkerFingerprints(marker, currentFp, true, requirePeer);
    return {
      appEnv: resolvedEnv,
      databaseUrl: facts.databaseUrl,
      paymentProvider: provider,
      sadadMode: sadadModeEnv,
      marker,
    };
  }

  if (resolvedEnv === "dev") {
    if (marker.environment !== "development") {
      throw new RuntimeIdentityError(
        "ENV_MARKER_MISMATCH",
        "Dev requires the development marker.",
      );
    }
    if (marker.sadadMode !== "test") {
      throw new RuntimeIdentityError(
        "SADAD_MODE_MISMATCH",
        "Dev marker requires sadad_mode=test.",
      );
    }
    assertMarkerFingerprints(
      marker,
      currentFp,
      provider === "sadad",
      requirePeer,
    );
    return {
      appEnv: resolvedEnv,
      databaseUrl: facts.databaseUrl,
      paymentProvider: provider,
      sadadMode: sadadModeEnv,
      marker,
    };
  }

  // local (file: only)
  if (marker.environment !== "development") {
    throw new RuntimeIdentityError(
      "ENV_MARKER_MISMATCH",
      "Local requires the development marker.",
    );
  }
  if (marker.sadadMode === "live") {
    throw new RuntimeIdentityError(
      "SADAD_MODE_MISMATCH",
      "Local cannot use a live sadad_mode marker.",
    );
  }
  if (provider === "sadad") {
    if (marker.sadadMode !== "test") {
      throw new RuntimeIdentityError(
        "SADAD_MODE_MISMATCH",
        "Local Sadad requires sadad_mode=test.",
      );
    }
    assertMarkerFingerprints(marker, currentFp, true, requirePeer);
  } else if (
    marker.sadadKeyFp !== null ||
    marker.sadadPeerFp !== null ||
    currentFp !== null
  ) {
    assertMarkerFingerprints(marker, currentFp, false, requirePeer);
  }

  return {
    appEnv: resolvedEnv,
    databaseUrl: facts.databaseUrl,
    paymentProvider: provider,
    sadadMode: sadadModeEnv,
    marker,
  };
}

class StartupDbCheckTimeout extends Error {}

function withStartupTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new StartupDbCheckTimeout("startup db check timed out")),
      timeoutMs,
    );
  });
  // If the timeout wins, the query may still fail later; keep that rejection handled.
  work.catch(() => {});
  // Promise.race only stops waiting. @libsql/client's custom `fetch` could abort the
  // request, but a separate check client built from CMS_DATABASE_URL would dial that
  // URL even when the caller passed a file client (tests do this), so the underlying
  // request may outlive the timeout.
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Startup DB check budget: two attempts of 4s each, so a hung Turso connection
 * fails in about 8s instead of running into the platform's 300s limit.
 */
export const STARTUP_DB_CHECK_TIMEOUT_MS = 4_000;
export const STARTUP_DB_CHECK_ATTEMPTS = 2;

type AttemptOutcome = "timed out" | "failed";

/**
 * Clear startup error. Names the database host only, never the URL or token.
 * The underlying error is not attached, because driver errors can quote the URL.
 * The wording follows the last attempt's outcome.
 */
function startupDbCheckError(outcomes: AttemptOutcome[], databaseUrl: string) {
  const host =
    databaseHost(databaseUrl || "file:./data/menu.db") ?? "local file database";
  const last = outcomes[outcomes.length - 1] ?? "failed";
  return new Error(
    "cms-env-guard: startup database check " +
      last +
      " for database host " +
      host +
      " after " +
      outcomes.length +
      " attempts (" +
      outcomes.join(", ") +
      ").",
  );
}

async function readEnvMarker(
  client: DbClient,
  databaseUrl: string,
): Promise<EnvMarkerRow | null> {
  const outcomes: AttemptOutcome[] = [];
  for (let attempt = 1; attempt <= STARTUP_DB_CHECK_ATTEMPTS; attempt++) {
    try {
      const result = await withStartupTimeout(
        Promise.resolve().then(() =>
          client.execute(
            "SELECT environment, sadad_mode, sadad_key_fp, sadad_peer_fp FROM env_marker WHERE id = 1",
          ),
        ),
        STARTUP_DB_CHECK_TIMEOUT_MS,
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        environment:
          typeof row.environment === "string" ? row.environment : null,
        sadadMode: typeof row.sadad_mode === "string" ? row.sadad_mode : null,
        sadadKeyFp:
          typeof row.sadad_key_fp === "string" ? row.sadad_key_fp : null,
        sadadPeerFp:
          typeof row.sadad_peer_fp === "string" ? row.sadad_peer_fp : null,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/no such table|no such column/i.test(message)) return null;
      outcomes.push(
        error instanceof StartupDbCheckTimeout ? "timed out" : "failed",
      );
    }
  }
  throw startupDbCheckError(outcomes, databaseUrl);
}

let cachedIdentity: Promise<RuntimeIdentity> | undefined;
let cachedBootIdentity: Promise<RuntimeIdentity> | undefined;

export function resetRuntimeIdentityCacheForTests() {
  cachedIdentity = undefined;
  cachedBootIdentity = undefined;
}

/** Synchronous pre-DB check for payment provider and Vercel APP_ENV rules. */
export function assertPaymentProviderAllowed(
  env: Record<string, string | undefined> = process.env,
  databaseUrl = env.CMS_DATABASE_URL || "file:./data/menu.db",
) {
  checkPreDbEnv(env, databaseUrl);
}

/**
 * Process-cached runtime identity check. Fails closed on env, origin, marker,
 * sadad_mode, or key fingerprint mismatch before any DB write or Sadad call.
 */
export async function assertRuntimeIdentity(
  client?: DbClient,
  options: {
    bypassCache?: boolean;
    env?: Record<string, string | undefined>;
    databaseUrl?: string;
    requirePeerFingerprint?: boolean;
  } = {},
): Promise<RuntimeIdentity> {
  const requirePeerFingerprint = options.requirePeerFingerprint ?? true;
  if (!options.bypassCache && !client && !options.env && !options.databaseUrl) {
    if (requirePeerFingerprint && cachedIdentity) {
      return cachedIdentity;
    }
    if (!requirePeerFingerprint) {
      const existing = cachedIdentity ?? cachedBootIdentity;
      if (existing) return existing;
    }
  }

  const run = async (): Promise<RuntimeIdentity> => {
    const env = options.env ?? process.env;
    const databaseUrl =
      options.databaseUrl ?? env.CMS_DATABASE_URL ?? "file:./data/menu.db";
    checkPreDbEnv(env, databaseUrl);
    const activeClient = client ?? (await import("./db")).db;
    const marker = await readEnvMarker(activeClient, databaseUrl);
    return evaluateRuntimeIdentity({
      env,
      databaseUrl,
      marker,
      requirePeerFingerprint,
    });
  };

  if (options.bypassCache || client || options.env || options.databaseUrl) {
    return run();
  }

  if (requirePeerFingerprint) {
    cachedIdentity = run().catch((error) => {
      cachedIdentity = undefined;
      throw error;
    });
    return cachedIdentity;
  }

  cachedBootIdentity = run().catch((error) => {
    cachedBootIdentity = undefined;
    throw error;
  });
  return cachedBootIdentity;
}

/** Server-side fail-closed limits before launching Sadad in APP_ENV=dev. */
export function assertDevSadadLaunchAllowed(
  amountMinor: number,
  env: Record<string, string | undefined> = process.env,
  databaseUrl = env.CMS_DATABASE_URL || "file:./data/menu.db",
) {
  let currentEnv: AppEnv;
  try {
    currentEnv = resolveAppEnv(env, databaseUrl);
  } catch {
    throw new OrderError("ENV_IDENTITY_INVALID", 403);
  }
  if (currentEnv !== "dev") return;

  const originError = validateSadadPublicOrigin(
    "dev",
    env.SADAD_PUBLIC_ORIGIN,
    true,
  );
  if (originError) {
    throw new OrderError(originError, 403);
  }
  if (env.DEV_SADAD_ENABLED !== "1") {
    throw new OrderError("DEV_SADAD_DISABLED", 403);
  }
  const rawCap = trim(env.DEV_SADAD_MAX_MINOR);
  if (!/^\d+$/.test(rawCap)) {
    throw new OrderError("DEV_SADAD_MAX_MINOR_REQUIRED", 403);
  }
  const cap = Number(rawCap);
  if (!Number.isSafeInteger(cap) || cap < 1) {
    throw new OrderError("DEV_SADAD_MAX_MINOR_REQUIRED", 403);
  }
  if (
    !Number.isSafeInteger(amountMinor) ||
    amountMinor <= 0 ||
    amountMinor > cap
  ) {
    throw new OrderError("DEV_SADAD_CAP_EXCEEDED", 409);
  }
}
