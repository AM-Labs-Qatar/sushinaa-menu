/**
 * Measures place → kitchen SSE event latency on a disposable file DB.
 */
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { menuSchema } from "../src/cms/schema";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import { withOrderingMode } from "../src/branches/ordering-modes";
import { prepareTestDb } from "../tests/helpers/test-db";

const nodeRequire = createRequire(import.meta.url);
const outDir = process.argv[2] || "/opt/cursor/artifacts";
mkdirSync(outDir, { recursive: true });
const ADMIN_TOKEN = "sse-latency-admin";

function installStaffCookie(token: string) {
  const headers = nodeRequire("next/headers") as { cookies: unknown };
  headers.cookies = async () => ({
    get: (name: string) =>
      name === "sushinaa-admin" ? { value: token } : undefined,
  });
}

function post(url: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: {
      origin: "http://localhost",
      host: "localhost",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "sn-sse-latency-"));
  process.env.CMS_DATABASE_URL = `file:${join(dir, "test.db")}`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "preview";
  delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;

  await prepareTestDb(process.env.CMS_DATABASE_URL);
  installStaffCookie(ADMIN_TOKEN);
  const repository = await import("../src/ordering/checkout/repository");
  await repository.initOrders();
  const { db } = await import("../src/cms/db");
  const baseMenu = menuSchema.parse(
    JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
  );
  const menu = {
    ...baseMenu,
    branches: baseMenu.branches.map((branch) =>
      branch.slug === "down-town"
        ? {
            ...branch,
            orderingModes: withOrderingMode(
              branch.orderingModes ?? ["pickup"],
              "staff",
              true,
            ),
            hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
          }
        : {
            ...branch,
            hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
          },
    ),
  };
  const dish = menu.dishes.find(
    (d) =>
      d.channels.pickup.visible &&
      d.channels.pickup.available &&
      d.kind.type === "simple" &&
      unitPrice(d, defaultSelection(d)) > 0,
  )!;
  const selection = defaultSelection(dish);
  const unit = Math.round(unitPrice(dish, selection) * 100);
  await db.execute({
    sql: "INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)",
    args: [JSON.stringify(menu)],
  });
  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
      VALUES (?,?,?,?,?,1,NULL,?,?)`,
    args: ["US-sse-admin", "sse-admin", "x", "admin", null, now, now],
  });
  await db.execute({
    sql: `INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,?,?,?)`,
    args: [
      createHash("sha256").update(ADMIN_TOKEN).digest("hex"),
      "US-sse-admin",
      1,
      Date.now() + 3_600_000,
      now,
    ],
  });

  const { KITCHEN_WATCH_MS } = await import("../src/ordering/kitchen-watch");
  const createRoute = await import("../src/app/api/admin/orders/route");
  const eventsRoute = await import("../src/app/api/admin/orders/events/route");
  installStaffCookie(ADMIN_TOKEN);

  const streamResponse = await eventsRoute.GET(
    new Request("http://localhost/api/admin/orders/events", {
      headers: { accept: "text/event-stream" },
    }),
  );
  if (!streamResponse.ok || !streamResponse.body) {
    throw new Error(`SSE open failed ${streamResponse.status}`);
  }

  const reader = streamResponse.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let readyAt = 0;
  let eventAt = 0;
  let placedAt = 0;

  const waitFor = async (
    predicate: (chunk: string) => boolean,
    label: string,
    timeoutMs = 10_000,
  ) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate(buffer)) return;
      const { value, done } = await reader.read();
      if (done) throw new Error(`${label}: stream ended`);
      buffer += decoder.decode(value, { stream: true });
    }
    throw new Error(`${label}: timeout`);
  };

  await waitFor((chunk) => chunk.includes("event: ready"), "ready");
  readyAt = Date.now();

  placedAt = Date.now();
  const place = await createRoute.POST(
    post("http://localhost/api/admin/orders", {
      branchId: "down-town",
      plate: "SSE1",
      instructions: "",
      idempotencyKey: randomUUID().replace(/-/g, ""),
      lines: [
        {
          dishId: dish.id,
          selection,
          quantity: 1,
          note: "",
          expectedUnitMinor: unit,
        },
      ],
    }),
  );
  if (place.status !== 201) throw new Error(`place failed ${place.status}`);

  await waitFor((chunk) => chunk.includes("event: kitchen"), "kitchen event");
  eventAt = Date.now();
  reader.cancel().catch(() => undefined);

  const results = {
    watchMs: KITCHEN_WATCH_MS,
    readyToPlaceMs: placedAt - readyAt,
    placeToSseEventMs: eventAt - placedAt,
    underOneSecond: eventAt - placedAt < 1000,
  };
  writeFileSync(
    join(outDir, "proof-kitchen-sse-latency.json"),
    JSON.stringify(results, null, 2),
  );
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Kitchen SSE latency</title>
<style>body{font:16px/1.45 ui-sans-serif,system-ui;margin:32px;background:#111;color:#f5f5f5}
.ok{color:#7dffa3}.card{border:1px solid #333;border-radius:12px;padding:16px;background:#1a1a1a;max-width:640px}
table{border-collapse:collapse;width:100%}td,th{border:1px solid #333;padding:8px;text-align:left}</style></head><body>
<h1>Kitchen SSE latency</h1>
<div class="card">
<p class="${results.underOneSecond ? "ok" : ""}">Place → SSE <code>kitchen</code> event: <strong>${results.placeToSseEventMs} ms</strong></p>
<table>
<tr><th>Metric</th><th>Value</th></tr>
<tr><td>Server watch interval</td><td>${results.watchMs} ms</td></tr>
<tr><td>Place → SSE event</td><td>${results.placeToSseEventMs} ms</td></tr>
<tr><td>Under 1s?</td><td>${results.underOneSecond ? "yes" : "no"}</td></tr>
</table>
<p>Mechanism: <code>GET /api/admin/orders/events</code> (SSE) fingerprints kitchen activity every ${results.watchMs}ms and pushes <code>event: kitchen</code>. The Orders UI EventSource calls <code>poller.wake()</code>. The 2s poll remains as fallback when the stream drops.</p>
</div></body></html>`;
  writeFileSync(join(outDir, "proof-kitchen-sse-latency.html"), html);
  console.log(JSON.stringify(results, null, 2));
  db.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
