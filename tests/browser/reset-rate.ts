import { createClient } from "@libsql/client";
import { test } from "@playwright/test";

// The e2e server pins Date.now() to one origin, so a 15-minute sign-in or
// checkout window never expires during a run and never expires across runs.
// Counters are wiped between tests. A test that asserts the limit still does
// so inside that one test.
test.beforeEach(async () => {
  const url = process.env.CMS_DATABASE_URL || "";
  if (!url.startsWith("file:")) return;
  const db = createClient({ url });
  try {
    await db.execute("DELETE FROM login_attempts");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/no such table/i.test(message)) throw error;
  } finally {
    db.close();
  }
});
