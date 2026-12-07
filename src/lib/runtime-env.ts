export type AppEnv = "prod" | "dev" | "local";

const APP_ENVS: readonly AppEnv[] = ["prod", "dev", "local"];

function onVercel() {
  return Boolean(process.env.VERCEL);
}

function parsedAppEnv(): AppEnv | "missing" | "invalid" {
  const raw = process.env.APP_ENV?.trim() ?? "";
  if (!raw) return "missing";
  return APP_ENVS.find((env) => env === raw) ?? "invalid";
}

export function appEnv(): AppEnv {
  const parsed = parsedAppEnv();
  if (parsed === "missing") {
    if (!onVercel()) return "local";
    throw new Error("APP_ENV is required on Vercel.");
  }
  if (parsed === "invalid") throw new Error("APP_ENV must be prod, dev, or local.");
  return parsed;
}

export function appEnvOrNull(): AppEnv | null {
  const parsed = parsedAppEnv();
  if (parsed === "missing") return onVercel() ? null : "local";
  if (parsed === "invalid") return null;
  return parsed;
}
