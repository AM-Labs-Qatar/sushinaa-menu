import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createClient, type Client } from "@libsql/client";

const MIGRATIONS = join(process.cwd(), "db/migrations");

const MIGRATION_TABLE = `CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL
)`;

export class MigrateRefused extends Error {}

function resolveMigrateAppEnv(
  url: string,
  rawAppEnv: string | undefined,
): "prod" | "dev" | "local" {
  const trimmed = rawAppEnv?.trim().toLowerCase() ?? "";
  if (!trimmed) {
    if (url.startsWith("file:")) return "local";
    throw new MigrateRefused("APP_ENV is required for remote migrations.");
  }
  if (trimmed !== "prod" && trimmed !== "dev" && trimmed !== "local") {
    throw new MigrateRefused("APP_ENV must be prod, dev, or local.");
  }
  if (trimmed === "local" && !url.startsWith("file:")) {
    throw new MigrateRefused("APP_ENV=local requires a file: database URL.");
  }
  return trimmed;
}

async function readMarkerEnvironment(client: Client): Promise<string | null> {
  try {
    const result = await client.execute(
      "SELECT environment FROM env_marker WHERE id = 1",
    );
    const value = result.rows[0]?.environment;
    return typeof value === "string" ? value : null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/no such table/i.test(message)) return null;
    throw error;
  }
}

export async function migrate(
  url: string,
  authToken?: string,
  options: { appEnv?: string; migrationsDir?: string } = {},
) {
  const appEnv = resolveMigrateAppEnv(
    url,
    options.appEnv ?? process.env.APP_ENV,
  );
  const migrationsDir = options.migrationsDir ?? MIGRATIONS;
  const client = createClient({ url, authToken });
  try {
    const marker = await readMarkerEnvironment(client);
    if (appEnv === "prod" && marker !== "production") {
      throw new MigrateRefused(
        "Refusing migration: env_marker is not production for APP_ENV=prod.",
      );
    }
    if (appEnv === "dev" && marker !== "development") {
      throw new MigrateRefused(
        "Refusing migration: env_marker is not development for APP_ENV=dev.",
      );
    }
    if (appEnv === "local" && marker === "production") {
      throw new MigrateRefused(
        "Refusing migration: local cannot migrate a production marker database.",
      );
    }

    await client.execute(MIGRATION_TABLE);
    const applied = await client.execute(
      "SELECT id, checksum FROM schema_migrations",
    );
    const seen = new Map(
      applied.rows.map((row) => [String(row.id), String(row.checksum)]),
    );
    const files = readdirSync(migrationsDir)
      .filter((name) => name.endsWith(".sql"))
      .sort();
    let ran = 0;
    for (const name of files) {
      const id = name.slice(0, 4);
      const sql = readFileSync(join(migrationsDir, name), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const previous = seen.get(id);
      if (previous) {
        if (previous !== checksum) {
          throw new MigrateRefused(
            `Migration ${name} changed after it was applied.`,
          );
        }
        continue;
      }
      await client.executeMultiple(sql);
      await client.execute({
        sql: "INSERT INTO schema_migrations (id, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
        args: [id, name, checksum, new Date().toISOString()],
      });
      ran += 1;
    }
    return ran;
  } finally {
    client.close();
  }
}

async function main() {
  const url = process.env.CMS_DATABASE_URL || "file:./data/menu.db";
  const ran = await migrate(url, process.env.CMS_DATABASE_AUTH_TOKEN);
  process.stdout.write(
    ran ? `Applied ${ran} migration(s).\n` : "No pending migrations.\n",
  );
}

const invoked =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (invoked) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : "Migration failed."}\n`,
    );
    process.exitCode = 1;
  });
}
