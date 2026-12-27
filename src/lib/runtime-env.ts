export type AppEnv = "prod" | "dev" | "local";

const APP_ENVS: readonly AppEnv[] = ["prod", "dev", "local"];

function isOnVercel(env: Record<string, string | undefined> = process.env) {
  return Boolean(env.VERCEL && env.VERCEL !== "0" && env.VERCEL !== "false");
}

function parsedAppEnv(
  env: Record<string, string | undefined> = process.env,
): AppEnv | "missing" | "invalid" {
  const raw = env.APP_ENV?.trim() ?? "";
  if (!raw) return "missing";
  return APP_ENVS.find((value) => value === raw) ?? "invalid";
}

export function resolveAppEnv(
  env: Record<string, string | undefined> = process.env,
  databaseUrl = env.CMS_DATABASE_URL || "file:./data/menu.db",
): AppEnv {
  const onVercel = isOnVercel(env);
  const parsed = parsedAppEnv(env);
  if (parsed === "missing") {
    if (onVercel) throw new Error("APP_ENV is required on Vercel.");
    if (!databaseUrl.startsWith("file:")) {
      throw new Error("APP_ENV is required for remote databases.");
    }
    return "local";
  }
  if (parsed === "invalid")
    throw new Error("APP_ENV must be prod, dev, or local.");
  if (parsed === "local" && (onVercel || !databaseUrl.startsWith("file:"))) {
    throw new Error("APP_ENV=local requires a non-Vercel file: database.");
  }
  if (onVercel && databaseUrl.startsWith("file:")) {
    throw new Error("Vercel deployments cannot use a file: database.");
  }
  return parsed;
}

export function appEnv(): AppEnv {
  const parsed = parsedAppEnv();
  if (parsed === "missing") {
    if (!isOnVercel()) return "local";
    throw new Error("APP_ENV is required on Vercel.");
  }
  if (parsed === "invalid")
    throw new Error("APP_ENV must be prod, dev, or local.");
  return parsed;
}

export function appEnvOrNull(): AppEnv | null {
  const parsed = parsedAppEnv();
  if (parsed === "missing") return isOnVercel() ? null : "local";
  if (parsed === "invalid") return null;
  return parsed;
}
