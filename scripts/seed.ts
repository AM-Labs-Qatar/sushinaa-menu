import { readFileSync } from "node:fs";
import { loadEnvConfig } from "@next/env";
async function main() {
  loadEnvConfig(process.cwd());
  const { seedMenu, readMenu } = await import("../src/cms/repository");
  const { db, databaseUrl } = await import("../src/cms/db");
  try {
    if (databaseUrl.startsWith("file:")) {
      await db.execute(
        "CREATE TABLE IF NOT EXISTS env_marker (id INTEGER PRIMARY KEY CHECK (id = 1), environment TEXT NOT NULL)",
      );
      await db.execute(
        "INSERT INTO env_marker (id, environment) VALUES (1, 'development') ON CONFLICT(id) DO UPDATE SET environment = 'development'",
      );
    }
    const result = await seedMenu(
      JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
    );
    const { menu } = await readMenu();
    console.log(
      result.rowsAffected
        ? "Seeded original menu."
        : "Existing menu preserved.",
      menu.categories.length,
      "categories,",
      menu.dishes.length,
      "dishes.",
    );
  } finally {
    db.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
