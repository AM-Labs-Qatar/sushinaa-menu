import { createClient } from "@libsql/client";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DbClient } from "./sql";
export type { DbClient, DbRow, SqlStatement } from "./sql";

// Capture configuration once, but create no connection or files during route imports.
export const databaseUrl =
  process.env.CMS_DATABASE_URL || "file:./data/menu.db";
let client: DbClient | undefined;
/** File DBs: apply writer pragmas before the first query (never race with callers). */
let fileReady: Promise<void> | undefined;
function ensureClient() {
  if (client) return client;
  if (process.env.VERCEL && databaseUrl.startsWith("file:"))
    throw new Error(
      "Set CMS_DATABASE_URL to a remote libSQL database on Vercel.",
    );
  if (databaseUrl.startsWith("file:"))
    mkdirSync(dirname(databaseUrl.slice(5)), { recursive: true });
  client = createClient({
    url: databaseUrl,
    authToken: process.env.CMS_DATABASE_AUTH_TOKEN,
    // SQLite has one writer. Avoid pooling competing native write transactions locally.
    ...(databaseUrl.startsWith("file:") ? { concurrency: 1 } : {}),
  });
  if (databaseUrl.startsWith("file:")) {
    const open = client;
    fileReady = (async () => {
      await open.execute("PRAGMA busy_timeout = 5000");
      await open.execute("PRAGMA journal_mode = WAL");
    })();
  }
  return client;
}
export const db = new Proxy({} as DbClient, {
  get(_target, key) {
    const active = ensureClient();
    const value = Reflect.get(active, key);
    if (typeof value !== "function") return value;
    if (
      databaseUrl.startsWith("file:") &&
      ["execute", "batch", "transaction"].includes(String(key))
    ) {
      return async (...args: unknown[]) => {
        if (fileReady) await fileReady;
        for (let attempt = 0; ; attempt++) {
          try {
            return await value.apply(active, args);
          } catch (error) {
            // Pool exhaustion (TRANSACTION_ACTIVE) or SQLITE_BUSY: wait and retry.
            const code =
              error instanceof Error && "code" in error
                ? String(error.code)
                : "";
            const message = error instanceof Error ? error.message : "";
            const busy =
              code === "TRANSACTION_ACTIVE" ||
              code === "SQLITE_BUSY" ||
              /database is locked/i.test(message);
            if (attempt >= 100 || !busy) throw error;
            await new Promise((resolve) => setTimeout(resolve, 10 + attempt));
          }
        }
      };
    }
    return value.bind(active);
  },
});

let ready: Promise<unknown> | undefined;

export function initDb() {
  return (ready ??= (async () => {
    const { assertRuntimeIdentity } = await import("./env-guard");
    await assertRuntimeIdentity(undefined, { requirePeerFingerprint: false });
  })().catch((e) => {
    ready = undefined;
    throw e;
  }));
}
