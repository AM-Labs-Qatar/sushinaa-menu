import type { DbClient } from "./sql";
import {
  databaseHost,
  isProductionDeployment,
  LIVE_DATABASE_HOST,
  touchesLiveDatabaseHost,
} from "@/lib/deploy-env";
import { appEnv, type AppEnv } from "@/lib/runtime-env";

export type GuardMode = "report" | "enforce";

export function guardMode(): GuardMode {
  return process.env.CMS_ENV_GUARD === "enforce" ? "enforce" : "report";
}

export type GuardFacts = {
  appEnv: AppEnv;
  databaseUrl: string;
  paymentProvider: string | undefined;
  /** null when the env_marker table or row is absent. */
  marker: string | null;
};

/** Reasons this process must not serve. Empty means the setup matches the rules. */
export function guardProblems(facts: GuardFacts): string[] {
  const host = databaseHost(facts.databaseUrl);
  const problems: string[] = [];
  const mock = facts.paymentProvider?.toLowerCase() === "mock";
  const file = facts.databaseUrl.startsWith("file:");
  if (facts.appEnv === "prod") {
    if (host !== LIVE_DATABASE_HOST)
      problems.push("Production must use the live database hostname.");
    if (mock) problems.push("Production must not use a mock payment provider.");
    return problems;
  }
  if (host === LIVE_DATABASE_HOST || touchesLiveDatabaseHost(facts.databaseUrl))
    problems.push("Non-production must not use the live database hostname.");
  if (facts.marker !== "development")
    problems.push("Non-production must have the development marker.");
  if (facts.appEnv === "local" && !file)
    problems.push("Local must use a file database.");
  if (facts.appEnv === "dev" && file)
    problems.push("Dev must use a remote database.");
  return problems;
}

class StartupDbCheckTimeout extends Error {}

function withStartupTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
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
function startupDbCheckError(outcomes: AttemptOutcome[]) {
  const host =
    databaseHost(process.env.CMS_DATABASE_URL || "file:./data/menu.db")
    ?? "local file database";
  const last = outcomes[outcomes.length - 1] ?? "failed";
  return new Error(
    "cms-env-guard: startup database check " + last + " for database host " + host
    + " after " + outcomes.length + " attempts (" + outcomes.join(", ") + ").",
  );
}

async function readMarker(client: DbClient): Promise<string | null> {
  const outcomes: AttemptOutcome[] = [];
  for (let attempt = 1; attempt <= STARTUP_DB_CHECK_ATTEMPTS; attempt++) {
    try {
      const result = await withStartupTimeout(
        Promise.resolve().then(() =>
          client.execute("SELECT environment FROM env_marker WHERE id = 1"),
        ),
        STARTUP_DB_CHECK_TIMEOUT_MS,
      );
      const value = result.rows[0]?.environment;
      return typeof value === "string" ? value : null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/no such table/i.test(message)) return null;
      outcomes.push(error instanceof StartupDbCheckTimeout ? "timed out" : "failed");
    }
  }
  throw startupDbCheckError(outcomes);
}

let logged = false;

/**
 * Report-only by default: log and continue. CMS_ENV_GUARD=enforce refuses to start.
 * Never includes tokens or full connection strings.
 */
export function assertPaymentProviderAllowed() {
  if (isProductionDeployment() && process.env.PAYMENT_PROVIDER?.toLowerCase() === "mock")
    throw new Error("Production must not use a mock payment provider.");
}

export async function assertDatabaseAllowed(client: DbClient) {
  assertPaymentProviderAllowed();
  const problems = guardProblems({
    appEnv: appEnv(),
    databaseUrl: process.env.CMS_DATABASE_URL || "file:./data/menu.db",
    paymentProvider: process.env.PAYMENT_PROVIDER,
    marker: await readMarker(client),
  });
  const mode = guardMode();
  if (!logged) {
    logged = true;
    const line = problems.length
      ? `cms-env-guard ${mode}: ${problems.join(" ")}`
      : "cms-env-guard ok";
    process.stderr.write(`${line}\n`);
  }
  if (problems.length && mode === "enforce") {
    throw new Error(`cms-env-guard: ${problems.join(" ")}`);
  }
}
