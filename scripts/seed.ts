import { readFileSync } from "node:fs";
import { loadEnvConfig } from "@next/env";
async function main() {
  loadEnvConfig(process.cwd());
  const { db, databaseUrl } = await import("../src/cms/db");
  const { migrate } = await import("./migrate");
  try {
    if (databaseUrl.startsWith("file:")) {
      await migrate(databaseUrl, process.env.CMS_DATABASE_AUTH_TOKEN);
      const row = (
        await db.execute("SELECT environment FROM env_marker WHERE id = 1")
      ).rows[0];
      if (row && String(row.environment) !== "development") {
        throw new Error(
          `Refusing to seed: env_marker is ${String(row.environment)}.`,
        );
      }
      if (!row) {
        await db.execute(
          "INSERT INTO env_marker (id, environment) VALUES (1, 'development')",
        );
      }
    }
    const { seedMenu, readMenu } = await import("../src/cms/repository");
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
